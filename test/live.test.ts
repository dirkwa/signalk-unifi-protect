import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AppLike } from 'signalk-container-helper'
import { describe, expect, it } from 'vitest'
import { Go2rtc, go2rtcCommand, go2rtcSource } from '../src/live.js'

describe('go2rtc', () => {
  it('reads Protect streams over RTSPS without the certificate check or SRTP', () => {
    expect(go2rtcSource('rtsps://192.168.0.247:7441/AbC123?enableSrtp')).toBe(
      'rtspx://192.168.0.247:7441/AbC123'
    )
  })

  it('keeps its API on loopback, its RTSP server off and asks no STUN server', () => {
    const [binary, flag, json] = go2rtcCommand({ api: 1984, webrtc: 8555 })
    expect([binary, flag]).toEqual(['go2rtc', '-config'])
    expect(JSON.parse(json ?? '')).toMatchObject({
      api: { listen: '127.0.0.1:1984' },
      rtsp: { listen: '' },
      webrtc: { listen: ':8555', ice_servers: [] }
    })
  })
})

describe('Go2rtc', () => {
  const app = { debug: () => undefined, error: () => undefined, setPluginStatus: () => undefined }

  async function fakeGo2rtc(handler: (req: IncomingMessage, res: ServerResponse) => void) {
    const server = createServer(handler)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const go2rtc = new Go2rtc(app as unknown as AppLike, 'test', { api: port, webrtc: 0 })
    return { server, go2rtc, port }
  }

  it('registers a stream again once a restarted go2rtc has forgotten it', async () => {
    const known = new Set<string>()
    let patches = 0
    const { server, go2rtc } = await fakeGo2rtc((req, res) => {
      const url = new URL(req.url ?? '', 'http://x')
      const name = url.searchParams.get('name') ?? url.searchParams.get('src') ?? ''
      if (req.method === 'PATCH') {
        patches += 1
        known.add(name)
      }
      res.statusCode = req.method === 'GET' && !known.has(name) ? 404 : 200
      res.end()
    })
    try {
      await go2rtc.ensureStream('cockpit-medium', 'rtsps://h:7441/a')
      await go2rtc.ensureStream('cockpit-medium', 'rtsps://h:7441/a')
      expect(patches).toBe(1)
      known.clear()
      await go2rtc.ensureStream('cockpit-medium', 'rtsps://h:7441/a')
      expect(patches).toBe(2)
    } finally {
      server.close()
    }
  })

  it('closes the browser response when go2rtc cuts the video off', async () => {
    const { server, go2rtc } = await fakeGo2rtc((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/mp4' })
      res.write('partial')
      setTimeout(() => res.destroy(), 20)
    })
    const front = createServer((_req, res) => {
      go2rtc.pipeMp4('cockpit-medium', res)
    })
    await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = front.address() as AddressInfo
      const res = await fetch(`http://127.0.0.1:${String(port)}/`)
      await expect(res.text()).rejects.toThrow()
    } finally {
      front.close()
      server.close()
    }
  })

  it('asks go2rtc for nothing once the browser has gone', async () => {
    let asked = false
    const { server, go2rtc } = await fakeGo2rtc((_req, res) => {
      asked = true
      res.end()
    })
    try {
      const res = { destroyed: true, writableEnded: false } as unknown as ServerResponse
      go2rtc.pipeMp4('cockpit-medium', res)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(asked).toBe(false)
    } finally {
      server.close()
    }
  })
})
