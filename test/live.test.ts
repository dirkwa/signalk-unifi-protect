import { describe, expect, it } from 'vitest'
import { go2rtcCommand, go2rtcSource } from '../src/live.js'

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
