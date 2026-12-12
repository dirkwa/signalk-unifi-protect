import { describe, expect, it } from 'vitest'
import { FOLLOW_HOLD_MS, answerSendsVideo, followed, parseAnswer } from '../src/cameras-model.js'

const cam = (key: string, motion: boolean) => ({ key, name: key, motion })

describe('followed', () => {
  it('keeps the shown camera while it sees motion', () => {
    expect(followed([cam('a', true), cam('b', true)], 'a', 0, 1000)).toBe('a')
  })

  it('keeps it a while after its motion ended', () => {
    expect(followed([cam('a', false), cam('b', true)], 'a', 0, FOLLOW_HOLD_MS - 1)).toBe('a')
  })

  it('switches to a camera with motion after that', () => {
    expect(followed([cam('a', false), cam('b', true)], 'a', 0, FOLLOW_HOLD_MS)).toBe('b')
  })

  it('stays put when no camera sees motion', () => {
    expect(followed([cam('a', false), cam('b', false)], 'a', 0, 60_000)).toBe('a')
  })

  it('never switches to a camera it cannot play', () => {
    const skip = new Set(['b'])
    expect(followed([cam('a', false), cam('b', true)], 'a', 0, 60_000, skip)).toBe('a')
    expect(followed([cam('a', false), cam('b', true), cam('c', true)], 'a', 0, 60_000, skip)).toBe(
      'c'
    )
  })

  it('leaves a camera it cannot play for one with motion, even while it sees motion', () => {
    const skip = new Set(['a'])
    expect(followed([cam('a', true), cam('b', true)], 'a', 0, 0, skip)).toBe('b')
    expect(followed([cam('a', true), cam('b', false)], 'a', 0, 0, skip)).toBe('a')
  })
})

// go2rtc 1.10.0's answers to an offer of H.264 video and Opus sound, trimmed.
const session = ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0 1']
const video = (direction: string) => [
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=mid:0',
  'a=rtpmap:96 H264/90000',
  direction
]
const audio = [
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=mid:1',
  'a=rtpmap:111 opus/48000/2',
  'a=sendonly'
]
const sdp = (...lines: string[][]) => lines.flat().join('\r\n') + '\r\n'

describe('answerSendsVideo', () => {
  it('is true for an H.264 camera', () => {
    expect(answerSendsVideo(sdp(session, video('a=sendonly'), audio))).toBe(true)
  })

  it('is false when go2rtc has no codec for the browser, the video inactive', () => {
    expect(answerSendsVideo(sdp(session, video('a=inactive'), audio))).toBe(false)
  })

  it('is false without a video section or with a rejected one', () => {
    expect(answerSendsVideo(sdp(session, audio))).toBe(false)
    expect(
      answerSendsVideo(
        sdp(session, ['m=video 0 UDP/TLS/RTP/SAVPF 96', 'a=mid:0', 'a=sendonly'], audio)
      )
    ).toBe(false)
  })

  it('follows the session direction when the video has none', () => {
    expect(answerSendsVideo(sdp(session, video('a=mid:0')))).toBe(true)
    expect(answerSendsVideo(sdp([...session, 'a=inactive'], video('a=mid:0')))).toBe(false)
  })

  it('prefers the direction of the video section to that of the session', () => {
    expect(answerSendsVideo(sdp([...session, 'a=inactive'], video('a=sendonly')))).toBe(true)
    expect(answerSendsVideo(sdp(session, video('a=recvonly'), audio))).toBe(false)
  })

  it('reads the direction from attributes only', () => {
    expect(answerSendsVideo(sdp(['v=0', 's=inactive', 't=0 0'], video('a=mid:0')))).toBe(true)
  })

  it('is true when any of several video sections sends', () => {
    expect(answerSendsVideo(sdp(session, video('a=inactive'), video('a=sendrecv')))).toBe(true)
  })

  it('reads answers with bare line feeds', () => {
    expect(answerSendsVideo(sdp(session, video('a=sendonly')).replaceAll('\r\n', '\n'))).toBe(true)
  })
})

describe('parseAnswer', () => {
  it('drops malformed cameras', () => {
    expect(parseAnswer({ live: true, reason: '', cameras: [cam('a', false), { key: 1 }] })).toEqual(
      { live: true, reason: '', cameras: [cam('a', false)] }
    )
    expect(parseAnswer({ cameras: [] })).toBeUndefined()
  })
})
