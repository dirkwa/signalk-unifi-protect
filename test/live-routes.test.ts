import type { IncomingMessage, ServerResponse } from 'node:http'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { CameraState } from '../src/detections.js'
import {
  registerLiveRoutes,
  type LiveRequest,
  type LiveResponse,
  type LiveSource
} from '../src/live-routes.js'

type Handler = (req: LiveRequest, res: LiveResponse) => void

const CAMERAS: CameraState[] = [{ id: 'c1', key: 'cockpit', name: 'Cockpit', motion: true }]

function routes(source: Partial<LiveSource>) {
  const handlers = new Map<string, Handler>()
  registerLiveRoutes(
    {
      get: (path, handler) => handlers.set(`GET ${path}`, handler),
      post: (path, handler) => handlers.set(`POST ${path}`, handler)
    },
    {
      cameras: () => CAMERAS,
      liveState: () => ({ ready: true, reason: '' }),
      stream: (camera, quality) => Promise.resolve(`${camera.key}-${quality}`),
      answer: () => Promise.resolve('answer-sdp'),
      pipeMp4: vi.fn(),
      error: vi.fn(),
      ...source
    }
  )
  return handlers
}

function call(
  handler: Handler | undefined,
  params: Record<string, string>,
  query: Record<string, unknown> = {},
  body?: string
) {
  const req = Object.assign(new PassThrough(), { params, query }) as unknown as LiveRequest
  const sent: { status: number; json?: unknown; type?: string; text?: string } = { status: 200 }
  let done: () => void = () => undefined
  const finished = new Promise<void>((resolve) => {
    done = resolve
  })
  const res = {
    headersSent: false,
    status(code: number) {
      sent.status = code
      return res
    },
    json(value: unknown) {
      sent.json = value
      done()
    },
    type(type: string) {
      sent.type = type
      return res
    },
    send(text: string) {
      sent.text = text
      done()
    }
  } as unknown as LiveResponse
  handler?.(req, res)
  if (body !== undefined) {
    ;(req as unknown as PassThrough).end(body)
  }
  return { sent, finished, req, res }
}

describe('live routes', () => {
  it('lists the cameras without their Protect ids', () => {
    const { sent } = call(routes({}).get('GET /cameras'), {})
    expect(sent.json).toEqual({
      live: true,
      reason: '',
      cameras: [{ key: 'cockpit', name: 'Cockpit', motion: true }]
    })
  })

  it('answers a WebRTC offer for the asked quality', async () => {
    const answer = vi.fn(() => Promise.resolve('answer-sdp'))
    const { sent, finished } = call(
      routes({ answer }).get('POST /live/:camera/webrtc'),
      { camera: 'cockpit' },
      { quality: 'high' },
      'offer-sdp'
    )
    await finished
    expect(answer).toHaveBeenCalledWith('cockpit-high', 'offer-sdp')
    expect(sent).toMatchObject({ type: 'application/sdp', text: 'answer-sdp' })
  })

  it('falls back to medium for an unknown quality', async () => {
    const stream = vi.fn((camera: CameraState, quality: string) =>
      Promise.resolve(`${camera.key}-${quality}`)
    )
    const pipeMp4 = vi.fn()
    call(
      routes({ stream, pipeMp4 }).get('GET /live/:camera/stream.mp4'),
      { camera: 'cockpit' },
      {
        quality: 'ultra'
      }
    )
    await vi.waitFor(() => {
      expect(pipeMp4).toHaveBeenCalled()
    })
    expect(stream.mock.calls[0]?.[1]).toBe('medium')
    expect(pipeMp4.mock.calls[0]?.[0]).toBe('cockpit-medium')
  })

  it('refuses while live video is not running, and unknown cameras', () => {
    const off = call(
      routes({ liveState: () => ({ ready: false, reason: 'Live video is off' }) }).get(
        'GET /live/:camera/stream.mp4'
      ),
      { camera: 'cockpit' }
    )
    expect(off.sent).toEqual({ status: 503, json: { error: 'Live video is off' } })
    const unknown = call(routes({}).get('GET /live/:camera/stream.mp4'), { camera: 'mast' })
    expect(unknown.sent.status).toBe(404)
  })

  it('logs why a stream failed and gives the page a fixed message', async () => {
    const error = vi.fn()
    const { sent, finished } = call(
      routes({ stream: () => Promise.reject(new Error('Protect gave no stream')), error }).get(
        'POST /live/:camera/webrtc'
      ),
      { camera: 'cockpit' },
      {},
      'offer'
    )
    await finished
    expect(sent).toMatchObject({
      status: 502,
      json: { error: 'Live video is not available for this camera' }
    })
    expect(error).toHaveBeenCalledWith('Live video of Cockpit: Protect gave no stream')
  })
})

// Keeps the node:http types in use for the casts above.
export type { IncomingMessage, ServerResponse }
