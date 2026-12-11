import { request, type ServerResponse } from 'node:http'
import { ManagedContainer, type AppLike, type StopOptions } from 'signalk-container-helper'

export const GO2RTC_IMAGE = 'docker.io/alexxit/go2rtc'
export const GO2RTC_TAG = '1.10.0'
const CONTAINER_NAME = 'unifi-protect-go2rtc'
const API_TIMEOUT_MS = 10_000

export interface LivePorts {
  /** go2rtc's HTTP API, on loopback only. */
  api: number
  /** WebRTC media, TCP and UDP, on every address: browsers connect to it directly. */
  webrtc: number
}

/**
 * go2rtc's whole configuration, given inline on its command line, so the
 * container needs no file. Its RTSP server stays off and it asks no STUN
 * server: browsers on the boat's network reach it by its own addresses.
 */
export function go2rtcCommand(ports: LivePorts): string[] {
  const config = {
    api: { listen: `127.0.0.1:${ports.api}`, origin: '' },
    rtsp: { listen: '' },
    webrtc: { listen: `:${ports.webrtc}`, ice_servers: [] },
    log: { format: 'text', level: 'warn' }
  }
  return ['go2rtc', '-config', JSON.stringify(config)]
}

/**
 * The source go2rtc reads a Protect stream from. `rtspx` is go2rtc's RTSPS
 * without a certificate check, as UniFi consoles serve a self-signed one, and
 * Protect's `enableSrtp` query is not for it.
 */
export function go2rtcSource(rtspsUrl: string): string {
  const url = new URL(rtspsUrl)
  url.protocol = 'rtspx:'
  url.searchParams.delete('enableSrtp')
  return url.toString().replace(/\?$/, '')
}

export class Go2rtc {
  private readonly container: ManagedContainer
  private readonly sources = new Map<string, string>()

  constructor(
    app: AppLike,
    pluginId: string,
    private readonly ports: LivePorts
  ) {
    this.container = new ManagedContainer({
      app,
      pluginId,
      name: CONTAINER_NAME,
      image: GO2RTC_IMAGE,
      defaultTag: GO2RTC_TAG,
      quiet: true,
      buildConfig: (tag) => ({
        image: GO2RTC_IMAGE,
        tag,
        // Host networking, so the WebRTC candidates go2rtc offers are the
        // computer's own addresses on the boat's network.
        networkMode: 'host',
        command: go2rtcCommand(ports),
        restart: 'unless-stopped',
        resources: { cpus: 1, memory: '256m', memorySwap: '256m', pidsLimit: 100 }
      }),
      readiness: { port: ports.api, path: '/api' }
    })
  }

  private get base(): string {
    return `http://127.0.0.1:${this.ports.api}`
  }

  async start(): Promise<void> {
    this.sources.clear()
    await this.container.start(GO2RTC_TAG)
  }

  stop(options?: StopOptions): Promise<void> {
    this.sources.clear()
    return this.container.stop(options)
  }

  /** Registers the stream with go2rtc, which connects to the camera only while someone watches. */
  async ensureStream(name: string, rtspsUrl: string): Promise<void> {
    const source = go2rtcSource(rtspsUrl)
    // go2rtc keeps streams in memory only, so a restarted container has
    // forgotten the ones registered before.
    if (this.sources.get(name) === source && (await this.knows(name))) {
      return
    }
    const query = new URLSearchParams({ name, src: source })
    // PATCH creates or updates the stream in memory; PUT would also try to
    // save go2rtc's config, which the inline config has no file for.
    const res = await fetch(`${this.base}/api/streams?${query.toString()}`, {
      method: 'PATCH',
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })
    if (!res.ok) {
      throw new Error(`go2rtc refused the stream ${name} (${String(res.status)})`)
    }
    this.sources.set(name, source)
  }

  private async knows(name: string): Promise<boolean> {
    const res = await fetch(`${this.base}/api/streams?src=${encodeURIComponent(name)}`, {
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })
    await res.body?.cancel()
    return res.ok
  }

  /** The WebRTC answer to a browser's offer (WHEP, SDP in and out). */
  async answer(name: string, offer: string): Promise<string> {
    const res = await fetch(`${this.base}/api/webrtc?src=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp' },
      body: offer,
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })
    if (!res.ok) {
      throw new Error(`go2rtc gave no WebRTC answer for ${name} (${String(res.status)})`)
    }
    return res.text()
  }

  /** Streams go2rtc's fragmented MP4 of the camera until the browser leaves. */
  pipeMp4(name: string, res: ServerResponse): void {
    if (res.destroyed || res.writableEnded) {
      return
    }
    const upstream = request(`${this.base}/api/stream.mp4?src=${encodeURIComponent(name)}`)
    upstream.on('response', (stream) => {
      res.writeHead(stream.statusCode ?? 502, {
        'Content-Type': stream.headers['content-type'] ?? 'video/mp4',
        'Cache-Control': 'no-store'
      })
      // A stream go2rtc cuts off is not ended for pipe(), so the browser's
      // response is closed here.
      stream.on('close', () => {
        if (!stream.complete) {
          res.destroy()
        }
      })
      stream.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502)
      }
      res.end()
    })
    res.on('close', () => upstream.destroy())
    upstream.end()
  }
}
