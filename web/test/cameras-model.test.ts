import { describe, expect, it } from 'vitest'
import { FOLLOW_HOLD_MS, followed, parseAnswer } from '../src/cameras-model.js'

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
})

describe('parseAnswer', () => {
  it('drops malformed cameras', () => {
    expect(parseAnswer({ live: true, reason: '', cameras: [cam('a', false), { key: 1 }] })).toEqual(
      { live: true, reason: '', cameras: [cam('a', false)] }
    )
    expect(parseAnswer({ cameras: [] })).toBeUndefined()
  })
})
