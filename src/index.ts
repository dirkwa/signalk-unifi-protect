import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Path, Plugin, ServerAPI } from '@signalk/server-api'
import type WebSocket from 'ws'
import { ConfigSchema, DEFAULTS, type Config } from './config.js'
import { findProtectConsoles } from './discovery.js'
import { eventPathDeclarer } from './event-paths.js'
import { Detections, type PathMeta, type PathUpdate } from './detections.js'
import { CertificateChanged, ProtectClient, keepAlive, type Pin } from './protect-client.js'

const PLUGIN_ID = 'signalk-unifi-protect'
const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 60_000
/** Resends every value, and drops a motion event whose end Protect never sent. */
const REFRESH_MS = 60_000
const KEEPALIVE_MS = 30_000

/** A failure retrying cannot mend: the user has to choose. */
class HostNeeded extends Error {}

interface Target {
  /** Empty to find the console on the network. */
  host: string
  apiKey: string
  pin: Pin
}

function withDefaults(saved: object): Required<Config> {
  const config = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS) as (keyof Config)[]) {
    const value = (saved as Record<string, unknown>)[key]
    if (typeof value === 'string') {
      config[key] = value
    }
  }
  return config
}

function filePin(file: string, configured: string, onTrust: (fp: string) => void): Pin {
  return {
    expected() {
      if (configured.trim() !== '') {
        return configured
      }
      try {
        const stored = readFileSync(file, 'utf8').trim()
        return stored === '' ? undefined : stored
      } catch {
        return undefined
      }
    },
    trust(fingerprint) {
      writeFileSync(file, fingerprint + '\n')
      onTrust(fingerprint)
    }
  }
}

export default function (app: ServerAPI): Plugin {
  // Bumped on every start and stop, so work begun by an earlier start ends.
  let generation = 0
  let socket: WebSocket | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let sweepTimer: ReturnType<typeof setInterval> | undefined
  let detections = new Detections()

  function publish(updates: PathUpdate[]): void {
    if (updates.length === 0) {
      return
    }
    app.handleMessage(PLUGIN_ID, {
      updates: [{ values: updates.map(({ path, value }) => ({ path: path as Path, value })) }]
    })
  }

  const declareEventPaths = eventPathDeclarer(app)

  function publishMeta(meta: PathMeta[]): void {
    if (meta.length === 0) {
      return
    }
    declareEventPaths(meta.map(({ path }) => path))
    app.handleMessage(PLUGIN_ID, {
      updates: [
        {
          meta: meta.map(({ path, displayName, description }) => ({
            path: path as Path,
            value: { displayName, description }
          }))
        }
      ]
    })
  }

  function rawText(data: WebSocket.RawData): string {
    if (Array.isArray(data)) {
      return Buffer.concat(data).toString('utf8')
    }
    return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8')
  }

  /** The configured host, or the one console on the network that runs Protect. */
  async function locate(configured: string): Promise<string> {
    if (configured !== '') {
      return configured
    }
    const consoles = await findProtectConsoles()
    const [only] = consoles
    if (only === undefined) {
      throw new Error(
        'No UniFi console running Protect answered on this network; set the Protect host'
      )
    }
    if (consoles.length > 1) {
      const list = consoles
        .map((c) => [c.hostname, c.model, c.address].filter((part) => part !== '').join(' '))
        .join(', ')
      throw new HostNeeded(`Several UniFi consoles answer (${list}); set the Protect host`)
    }
    app.debug(`Found ${only.model} ${only.hostname} at ${only.address}`)
    return only.address
  }

  async function connect(target: Target, retryMs: number): Promise<void> {
    const run = generation
    const current = (): boolean => run === generation
    const retry = (why: string, quietly = false): void => {
      if (!current()) {
        return
      }
      const text = `${why}; retrying in ${Math.round(retryMs / 1000)} s`
      if (quietly) {
        app.setPluginStatus(text)
      } else {
        app.setPluginError(text)
      }
      retryTimer = setTimeout(() => {
        void connect(target, Math.min(retryMs * 2, RETRY_MAX_MS))
      }, retryMs)
    }

    try {
      const host = await locate(target.host)
      if (!current()) {
        return
      }
      app.setPluginStatus(`Connecting to ${host}`)
      const client = new ProtectClient(host, target.apiKey, target.pin)
      const cameras = await client.cameras()
      if (!current()) {
        return
      }
      publishMeta(
        detections.setCameras(
          cameras.map((c) => ({
            id: c.id,
            name: c.name,
            smartDetectTypes: c.featureFlags?.smartDetectTypes ?? []
          }))
        )
      )
      publish(detections.changes(Date.now()))

      const ws = await client.events()
      if (!current()) {
        ws.terminate()
        return
      }
      socket = ws
      let opened = false
      const keepalive = keepAlive(ws, KEEPALIVE_MS)
      ws.on('open', () => {
        opened = true
        retryMs = RETRY_MIN_MS
        app.setPluginStatus(`Watching ${cameras.length} cameras`)
      })
      ws.on('message', (data: WebSocket.RawData) => {
        let message: unknown
        try {
          message = JSON.parse(rawText(data))
        } catch {
          return
        }
        publish(detections.handle(message, Date.now()))
      })
      let lastError = ''
      ws.on('error', (err) => {
        lastError = err.message
      })
      ws.on('close', (code) => {
        clearInterval(keepalive)
        if (socket === ws) {
          socket = undefined
          publish(detections.clear(Date.now()))
          // A stream that was up and drops is reconnected at once; only a
          // reconnect that fails is an error.
          retry(`Event stream closed (${lastError === '' ? String(code) : lastError})`, opened)
        }
      })
    } catch (err) {
      if (!current()) {
        return
      }
      if (err instanceof HostNeeded) {
        app.setPluginError(err.message)
        return
      }
      if (err instanceof CertificateChanged) {
        app.setPluginError(
          `${err.message}. If you renewed it, enter that fingerprint in the plugin settings.`
        )
        return
      }
      retry(err instanceof Error ? err.message : String(err))
    }
  }

  return {
    id: PLUGIN_ID,
    name: 'UniFi Protect',
    description: 'Motion and smart detections from UniFi Protect cameras',
    schema: () => ConfigSchema,

    start(partial: object) {
      // The server does not apply schema defaults at runtime.
      const config = withDefaults(partial)
      if (config.apiKey.trim() === '') {
        app.setPluginError('Set an API key')
        return
      }
      generation++
      detections = new Detections()
      const pin = filePin(
        join(app.getDataDirPath(), 'certificate-fingerprint'),
        config.certificateFingerprint,
        (fingerprint) => {
          app.debug(`Trusting the console's certificate ${fingerprint}`)
        }
      )
      sweepTimer = setInterval(() => {
        publish(detections.refresh(Date.now()))
      }, REFRESH_MS)
      const host = config.host.trim()
      app.setPluginStatus(host === '' ? 'Looking for the Protect console' : `Connecting to ${host}`)
      void connect({ host, apiKey: config.apiKey.trim(), pin }, RETRY_MIN_MS)
    },

    stop() {
      generation++
      clearTimeout(retryTimer)
      clearInterval(sweepTimer)
      const ws = socket
      socket = undefined
      ws?.terminate()
      publish(detections.clear(Date.now()))
    }
  }
}
