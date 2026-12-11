export interface Camera {
  key: string
  name: string
  motion: boolean
}

export interface CamerasAnswer {
  live: boolean
  reason: string
  cameras: Camera[]
}

/** How long a camera followed for motion stays on screen after the motion ends. */
export const FOLLOW_HOLD_MS = 10_000

export function parseAnswer(body: unknown): CamerasAnswer | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined
  }
  const { live, reason, cameras } = body as Record<string, unknown>
  if (typeof live !== 'boolean' || !Array.isArray(cameras)) {
    return undefined
  }
  return {
    live,
    reason: typeof reason === 'string' ? reason : '',
    cameras: cameras.filter(
      (c): c is Camera =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as Camera).key === 'string' &&
        typeof (c as Camera).name === 'string' &&
        typeof (c as Camera).motion === 'boolean'
    )
  }
}

/**
 * The camera to show while following motion: the one shown keeps the screen
 * while it sees motion, and for a while after; then the first camera that
 * sees motion takes it.
 */
export function followed(
  cameras: readonly Camera[],
  shown: string | undefined,
  shownMotionSeenMs: number | undefined,
  nowMs: number
): string | undefined {
  const current = cameras.find((c) => c.key === shown)
  if (current?.motion) {
    return shown
  }
  const holding =
    current !== undefined &&
    shownMotionSeenMs !== undefined &&
    nowMs - shownMotionSeenMs < FOLLOW_HOLD_MS
  if (holding) {
    return shown
  }
  return cameras.find((c) => c.motion)?.key ?? shown
}
