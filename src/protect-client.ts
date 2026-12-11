import { request } from 'node:https'
import { isIP } from 'node:net'
import { connect, type TLSSocket } from 'node:tls'
import WebSocket from 'ws'

const API_ROOT = '/proxy/protect/integration/v1'
const REQUEST_TIMEOUT_MS = 15_000

export class CertificateChanged extends Error {
  constructor(readonly fingerprint: string) {
    super(`The console's certificate changed; its SHA-256 fingerprint is now ${fingerprint}`)
  }
}

export function normaliseFingerprint(fingerprint: string): string {
  return fingerprint.replace(/[^0-9a-f]/gi, '').toUpperCase()
}

export interface Pin {
  /** The fingerprint to require, or undefined to trust the first one seen. */
  expected(): string | undefined
  trust(fingerprint: string): void
}

/**
 * UniFi consoles serve a self-signed certificate, so the CA check cannot
 * vouch for them. The socket is opened here and its certificate compared with
 * the pinned one before anything, the API key included, is sent on it.
 */
async function pinnedSocket(address: string, pin: Pin): Promise<TLSSocket> {
  const { hostname, port } = new URL(`https://${address}`)
  const host = hostname.replace(/^\[|\]$/g, '')
  const socket = connect({
    host,
    port: port === '' ? 443 : Number(port),
    // SNI takes host names only.
    ...(isIP(host) === 0 ? { servername: host } : {}),
    rejectUnauthorized: false
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('secureConnect', resolve)
    socket.once('error', reject)
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => {
      socket.destroy(new Error(`No TLS handshake with ${address}`))
    })
  })
  socket.setTimeout(0)
  const seen = socket.getPeerCertificate().fingerprint256
  const fingerprint = normaliseFingerprint(seen)
  const expected = pin.expected()
  if (expected === undefined) {
    pin.trust(fingerprint)
  } else if (normaliseFingerprint(expected) !== fingerprint) {
    socket.destroy()
    throw new CertificateChanged(seen)
  }
  return socket
}

export interface ProtectCamera {
  id: string
  name: string
  featureFlags?: { smartDetectTypes?: string[] }
}

export const STREAM_QUALITIES = ['high', 'medium', 'low'] as const
export type StreamQuality = (typeof STREAM_QUALITIES)[number]

function streamUrl(body: unknown, quality: StreamQuality): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined
  }
  const url = (body as Record<string, unknown>)[quality]
  return typeof url === 'string' && url !== '' ? url : undefined
}

export class ProtectClient {
  constructor(
    private readonly host: string,
    private readonly apiKey: string,
    private readonly pin: Pin
  ) {}

  get(path: string): Promise<unknown> {
    return this.call('GET', path)
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const socket = await pinnedSocket(this.host, this.pin)
    const payload = body === undefined ? undefined : JSON.stringify(body)
    return new Promise((resolve, reject) => {
      const req = request(
        {
          method,
          path: API_ROOT + path,
          headers: {
            Host: this.host,
            'X-API-KEY': this.apiKey,
            Accept: 'application/json',
            ...(payload === undefined ? {} : { 'Content-Type': 'application/json' })
          },
          createConnection: () => socket,
          timeout: REQUEST_TIMEOUT_MS
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            const status = res.statusCode ?? 0
            if (status < 200 || status > 299) {
              reject(new Error(`${method} ${path} answered ${status}`))
              return
            }
            try {
              resolve(JSON.parse(text))
            } catch {
              reject(new Error(`${method} ${path} answered no JSON`))
            }
          })
        }
      )
      req.on('timeout', () => req.destroy(new Error(`${method} ${path} timed out`)))
      req.on('error', reject)
      req.end(payload)
    })
  }

  async cameras(): Promise<ProtectCamera[]> {
    const body = await this.get('/cameras')
    if (!Array.isArray(body)) {
      throw new Error('GET /cameras answered no list')
    }
    return body.filter(
      (c): c is ProtectCamera =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as ProtectCamera).id === 'string' &&
        typeof (c as ProtectCamera).name === 'string'
    )
  }

  /**
   * The camera's RTSPS address for one quality, enabling that stream on the
   * camera first when Protect has none for it yet.
   */
  async rtspsStream(cameraId: string, quality: StreamQuality): Promise<string> {
    const path = `/cameras/${encodeURIComponent(cameraId)}/rtsps-stream`
    const existing = streamUrl(await this.get(path), quality)
    if (existing !== undefined) {
      return existing
    }
    const created = streamUrl(await this.call('POST', path, { qualities: [quality] }), quality)
    if (created === undefined) {
      throw new Error(`Protect gave no ${quality} stream for camera ${cameraId}`)
    }
    return created
  }

  async events(): Promise<WebSocket> {
    const socket = await pinnedSocket(this.host, this.pin)
    return new WebSocket(`wss://${this.host}${API_ROOT}/subscribe/events`, {
      headers: { 'X-API-KEY': this.apiKey },
      createConnection: () => socket,
      handshakeTimeout: REQUEST_TIMEOUT_MS
    })
  }
}

/**
 * Pings the socket every `everyMs`; one that has not answered the previous
 * ping by then is ended, so a link that died without a close (console
 * rebooted, Wi-Fi gone) does not look open forever. Clear the returned
 * timer when the socket closes.
 */
export function keepAlive(ws: WebSocket, everyMs: number): ReturnType<typeof setInterval> {
  let answered = true
  ws.on('pong', () => {
    answered = true
  })
  return setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) {
      return
    }
    if (!answered) {
      ws.terminate()
      return
    }
    answered = false
    ws.ping()
  }, everyMs)
}
