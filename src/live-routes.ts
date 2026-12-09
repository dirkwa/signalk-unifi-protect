import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CameraState } from './detections.js'
import { STREAM_QUALITIES, type StreamQuality } from './protect-client.js'

const MAX_OFFER_BYTES = 64 * 1024

export interface LiveRequest extends IncomingMessage {
  params: Record<string, string | undefined>
  query: Record<string, unknown>
  body?: unknown
}

export interface LiveResponse extends ServerResponse {
  status(code: number): LiveResponse
  json(body: unknown): unknown
  type(type: string): LiveResponse
  send(body: string): unknown
}

type Handler = (req: LiveRequest, res: LiveResponse) => void

/** The routes are registered on whatever shape the server's router has. */
export interface Registrar {
  get(path: string, handler: Handler): unknown
  post(path: string, handler: Handler): unknown
}

export interface LiveSource {
  cameras(): CameraState[]
  /** Whether video can be asked for now, or why not. */
  liveState(): { ready: boolean; reason: string }
  /** Makes sure go2rtc has the stream and returns its go2rtc name. */
  stream(camera: CameraState, quality: StreamQuality): Promise<string>
  answer(stream: string, offer: string): Promise<string>
  pipeMp4(stream: string, res: ServerResponse): void
  /** Logs on the server what went wrong; the page gets a fixed message. */
  error(text: string): void
}

function quality(value: unknown): StreamQuality {
  return STREAM_QUALITIES.find((q) => q === value) ?? 'medium'
}

function readOffer(req: LiveRequest): Promise<string> {
  // The server's JSON parser leaves an SDP body unread.
  if (typeof req.body === 'string') {
    return Promise.resolve(req.body)
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OFFER_BYTES) {
        reject(new Error('Offer too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', reject)
  })
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const NOT_AVAILABLE = 'Live video is not available for this camera'

export function registerLiveRoutes(router: Registrar, source: LiveSource): void {
  router.get('/cameras', (_req, res) => {
    const { ready, reason } = source.liveState()
    res.json({
      live: ready,
      reason,
      cameras: source.cameras().map(({ key, name, motion }) => ({ key, name, motion }))
    })
  })

  const camera = (req: LiveRequest, res: LiveResponse): CameraState | undefined => {
    const state = source.liveState()
    if (!state.ready) {
      res.status(503).json({ error: state.reason })
      return undefined
    }
    const found = source.cameras().find((c) => c.key === req.params.camera)
    if (found === undefined) {
      res.status(404).json({ error: 'No such camera' })
    }
    return found
  }

  router.post('/live/:camera/webrtc', (req, res) => {
    const found = camera(req, res)
    if (found === undefined) {
      return
    }
    readOffer(req)
      .then(async (offer) => {
        const stream = await source.stream(found, quality(req.query.quality))
        res.type('application/sdp').send(await source.answer(stream, offer))
      })
      .catch((err: unknown) => {
        source.error(`Live video of ${found.name}: ${message(err)}`)
        if (!res.headersSent) {
          res.status(502).json({ error: NOT_AVAILABLE })
        }
      })
  })

  router.get('/live/:camera/stream.mp4', (req, res) => {
    const found = camera(req, res)
    if (found === undefined) {
      return
    }
    source
      .stream(found, quality(req.query.quality))
      .then((stream) => {
        source.pipeMp4(stream, res)
      })
      .catch((err: unknown) => {
        source.error(`Live video of ${found.name}: ${message(err)}`)
        if (!res.headersSent) {
          res.status(502).json({ error: NOT_AVAILABLE })
        }
      })
  })
}
