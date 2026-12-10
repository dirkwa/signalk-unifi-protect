import { describe, expect, it, vi } from 'vitest'
import { eventPathDeclarer } from '../src/event-paths.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('eventPathDeclarer', () => {
  it('declares each path event driven once', async () => {
    const app = {
      error: vi.fn(),
      setDefaultMetadata: vi
        .fn<(path: string, meta: object) => Promise<boolean>>()
        .mockResolvedValue(true)
    }
    const declare = eventPathDeclarer(app)
    declare(['unifiProtect.cockpit.motion', 'unifiProtect.cockpit.lastMotion'])
    declare(['unifiProtect.cockpit.motion', 'unifiProtect.mast.motion'])
    await settle()
    expect(app.setDefaultMetadata.mock.calls.map(([path]) => path).sort()).toEqual([
      'unifiProtect.cockpit.lastMotion',
      'unifiProtect.cockpit.motion',
      'unifiProtect.mast.motion'
    ])
    expect(app.setDefaultMetadata).toHaveBeenCalledWith('unifiProtect.cockpit.motion', {
      updateContract: 'event'
    })
  })

  it('logs a failure and goes on with the other paths', async () => {
    const app = {
      error: vi.fn(),
      setDefaultMetadata: vi
        .fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue(true)
    }
    eventPathDeclarer(app)(['a.b', 'c.d'])
    await settle()
    expect(app.error).toHaveBeenCalledWith('Could not set metadata for a.b: Error: disk full')
    expect(app.setDefaultMetadata).toHaveBeenCalledTimes(2)
  })

  it('tries a failed path again on the next call', async () => {
    const app = {
      error: vi.fn(),
      setDefaultMetadata: vi
        .fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue(true)
    }
    const declare = eventPathDeclarer(app)
    declare(['a.b'])
    await settle()
    declare(['a.b'])
    declare(['a.b'])
    await settle()
    expect(app.setDefaultMetadata).toHaveBeenCalledTimes(2)
  })

  it('does nothing on a server without setDefaultMetadata', () => {
    const app = { error: vi.fn() }
    expect(() => {
      eventPathDeclarer(app)(['a.b'])
    }).not.toThrow()
  })
})
