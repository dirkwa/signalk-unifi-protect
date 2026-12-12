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
 * sees motion takes it. Cameras in `skip`, whose video the browser cannot
 * play, neither take the screen nor keep it.
 */
export function followed(
  cameras: readonly Camera[],
  shown: string | undefined,
  shownMotionSeenMs: number | undefined,
  nowMs: number,
  skip: ReadonlySet<string> = new Set()
): string | undefined {
  const current = cameras.find((c) => c.key === shown && !skip.has(c.key))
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
  return cameras.find((c) => c.motion && !skip.has(c.key))?.key ?? shown
}

const DIRECTIONS = ['sendrecv', 'sendonly', 'recvonly', 'inactive']

function direction(lines: readonly string[]): string | undefined {
  return lines
    .filter((line) => line.startsWith('a='))
    .map((line) => line.slice(2))
    .find((value) => DIRECTIONS.includes(value))
}

/**
 * Whether a WebRTC answer from go2rtc sends video. To a browser that offers
 * none of the camera's codecs, such as H.265 from a camera with Protect's
 * Enhanced encoding, go2rtc answers with the video inactive and sends the
 * sound alone.
 */
export function answerSendsVideo(sdp: string): boolean {
  const [session = [], ...media] = sdp
    .split(/\r?\n(?=m=)/)
    .map((section) => section.split(/\r?\n/).filter((line) => line !== ''))
  const sessionDirection = direction(session) ?? 'sendrecv'
  return media.some((lines) => {
    const port = /^m=video (\d+)/.exec(lines[0] ?? '')?.[1]
    if (port === undefined || port === '0') {
      return false
    }
    const sends = direction(lines) ?? sessionDirection
    return sends === 'sendrecv' || sends === 'sendonly'
  })
}
