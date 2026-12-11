import { cameraKeys, type CameraInfo } from './naming.js'

/** Protect ends every event it starts; this only covers an end message lost in a reconnect. */
export const MAX_EVENT_MS = 10 * 60_000

export const PATH_ROOT = 'unifiProtect'

export interface PathUpdate {
  path: string
  value: boolean | string
}

export interface PathMeta {
  path: string
  displayName: string
  description: string
}

export interface CameraState {
  id: string
  key: string
  name: string
  motion: boolean
}

interface ActiveEvent {
  camera: string
  types: readonly string[]
  seenMs: number
}

interface EventItem {
  id: string
  type: string
  device: string
  start?: number
  end?: number
  smartDetectTypes?: readonly string[]
}

function asEventItem(message: unknown): { action: string; item: EventItem } | undefined {
  if (typeof message !== 'object' || message === null) {
    return undefined
  }
  const { type: action, item } = message as { type?: unknown; item?: unknown }
  if (typeof action !== 'string' || typeof item !== 'object' || item === null) {
    return undefined
  }
  const { id, type, device } = item as Partial<Record<keyof EventItem, unknown>>
  if (typeof id !== 'string' || typeof type !== 'string' || typeof device !== 'string') {
    return undefined
  }
  return { action, item: item as EventItem }
}

function detectedTypes(item: EventItem): readonly string[] | undefined {
  if (item.type === 'motion') {
    return []
  }
  if (item.type.startsWith('smartDetect')) {
    const types: unknown = item.smartDetectTypes
    return Array.isArray(types) ? types.filter((t): t is string => typeof t === 'string') : []
  }
  return undefined
}

/**
 * Turns the Protect event stream into on/off paths per camera: `motion` while
 * any motion or smart detection is open on it, and one path per smart
 * detection type the camera supports while such a detection is open.
 */
export class Detections {
  private cameras = new Map<string, { key: string; info: CameraInfo }>()
  private active = new Map<string, ActiveEvent>()
  private published = new Map<string, boolean | string>()

  setCameras(cameras: readonly CameraInfo[]): PathMeta[] {
    const keys = cameraKeys(cameras)
    this.cameras = new Map(cameras.map((info) => [info.id, { key: keys.get(info.id) ?? '', info }]))
    const meta: PathMeta[] = []
    for (const { key, info } of this.cameras.values()) {
      meta.push({
        path: `${PATH_ROOT}.${key}.motion`,
        displayName: `${info.name} motion`,
        description: `True while the camera ${info.name} detects motion`
      })
      for (const type of info.smartDetectTypes) {
        meta.push({
          path: `${PATH_ROOT}.${key}.${type}`,
          displayName: `${info.name} ${type}`,
          description: `True while the camera ${info.name} detects a ${type}`
        })
      }
      meta.push({
        path: `${PATH_ROOT}.${key}.lastMotion`,
        displayName: `${info.name} last motion`,
        description: `When the camera ${info.name} last started detecting motion`
      })
    }
    return meta
  }

  /** Each camera with its path segment and whether it sees motion now. */
  list(): CameraState[] {
    return [...this.cameras].map(([id, { key, info }]) => ({
      id,
      key,
      name: info.name,
      motion: this.published.get(`${PATH_ROOT}.${key}.motion`) === true
    }))
  }

  handle(message: unknown, nowMs: number): PathUpdate[] {
    const parsed = asEventItem(message)
    if (parsed) {
      const { action, item } = parsed
      const types = detectedTypes(item)
      if (types && this.cameras.has(item.device)) {
        const ended = action === 'remove' || typeof item.end === 'number'
        if (ended) {
          this.active.delete(item.id)
        } else {
          const isNew = !this.active.has(item.id)
          this.active.set(item.id, { camera: item.device, types, seenMs: nowMs })
          if (isNew && action === 'add') {
            const camera = this.cameras.get(item.device)
            const at = new Date(typeof item.start === 'number' ? item.start : nowMs)
            if (camera) {
              const path = `${PATH_ROOT}.${camera.key}.lastMotion`
              const value = at.toISOString()
              // Kept with the on/off values so refresh() sends it again too.
              this.published.set(path, value)
              return [...this.changes(nowMs), { path, value }]
            }
          }
        }
      }
    }
    return this.changes(nowMs)
  }

  /** Everything off: nothing can be seen while the event stream is down. */
  clear(nowMs: number): PathUpdate[] {
    this.active.clear()
    return this.changes(nowMs)
  }

  /**
   * Every value, changed or not. Values that only change on an event
   * would look stale to consumers that expire inputs (signalk-rules after
   * five minutes), so they are sent again regularly.
   */
  refresh(nowMs: number): PathUpdate[] {
    this.changes(nowMs)
    return [...this.published].map(([path, value]) => ({ path, value }))
  }

  changes(nowMs: number): PathUpdate[] {
    for (const [id, event] of this.active) {
      if (nowMs - event.seenMs > MAX_EVENT_MS) {
        this.active.delete(id)
      }
    }
    const updates: PathUpdate[] = []
    for (const [id, { key, info }] of this.cameras) {
      const open = [...this.active.values()].filter((e) => e.camera === id)
      const states: [string, boolean][] = [
        ['motion', open.length > 0],
        ...info.smartDetectTypes.map((t): [string, boolean] => [
          t,
          open.some((e) => e.types.includes(t))
        ])
      ]
      for (const [name, value] of states) {
        const path = `${PATH_ROOT}.${key}.${name}`
        if (this.published.get(path) !== value) {
          this.published.set(path, value)
          updates.push({ path, value })
        }
      }
    }
    return updates
  }
}
