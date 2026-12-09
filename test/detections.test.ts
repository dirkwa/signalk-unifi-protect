import { describe, expect, it } from 'vitest'
import { Detections, MAX_EVENT_MS } from '../src/detections.js'

const COCKPIT = '662549f601f67803e4000454'
const MAST = '687062c400bf2203e45e4053'

function setup(): Detections {
  const d = new Detections()
  d.setCameras([
    { id: COCKPIT, name: 'Cockpit', smartDetectTypes: [] },
    { id: MAST, name: 'Mast', smartDetectTypes: ['person', 'vehicle'] }
  ])
  d.changes(0)
  return d
}

// Shapes as recorded from Protect 7.3.74's integration event stream.
const motionAdd = (id: string, device: string, start: number) => ({
  type: 'add',
  item: { id, modelKey: 'event', type: 'motion', start, device }
})
const motionEnd = (id: string, device: string, start: number, end: number) => ({
  type: 'update',
  item: { id, type: 'motion', start, end, device, modelKey: 'event' }
})

describe('Detections', () => {
  it('publishes every path off once the cameras are known', () => {
    const d = new Detections()
    const meta = d.setCameras([
      { id: COCKPIT, name: 'Cockpit', smartDetectTypes: [] },
      { id: MAST, name: 'Mast', smartDetectTypes: ['person'] }
    ])
    expect(meta.map((m) => m.path)).toEqual([
      'unifiProtect.cockpit.motion',
      'unifiProtect.cockpit.lastMotion',
      'unifiProtect.mast.motion',
      'unifiProtect.mast.person',
      'unifiProtect.mast.lastMotion'
    ])
    expect(meta[0]?.displayName).toBe('Cockpit motion')
    expect(d.changes(0)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: false },
      { path: 'unifiProtect.mast.motion', value: false },
      { path: 'unifiProtect.mast.person', value: false }
    ])
  })

  it('turns motion on at the start and off at the end', () => {
    const d = setup()
    const start = Date.UTC(2026, 11, 9, 5, 56, 19)
    expect(d.handle(motionAdd('e1', COCKPIT, start), start + 3000)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: true },
      { path: 'unifiProtect.cockpit.lastMotion', value: '2026-12-09T05:56:19.000Z' }
    ])
    expect(d.handle(motionEnd('e1', COCKPIT, start, start + 19_000), start + 22_000)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: false }
    ])
  })

  it('keeps motion on while overlapping events are open', () => {
    const d = setup()
    d.handle(motionAdd('e1', COCKPIT, 0), 0)
    expect(d.handle(motionAdd('e2', COCKPIT, 1000), 1000)).toEqual([
      { path: 'unifiProtect.cockpit.lastMotion', value: '1970-01-01T00:00:01.000Z' }
    ])
    expect(d.handle(motionEnd('e1', COCKPIT, 0, 2000), 2000)).toEqual([])
    expect(d.handle(motionEnd('e2', COCKPIT, 1000, 3000), 3000)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: false }
    ])
  })

  it('reports smart detections by type, and as motion', () => {
    const d = setup()
    const add = {
      type: 'add',
      item: {
        id: 's1',
        type: 'smartDetectZone',
        device: MAST,
        start: 0,
        smartDetectTypes: ['person']
      }
    }
    expect(d.handle(add, 0)).toEqual([
      { path: 'unifiProtect.mast.motion', value: true },
      { path: 'unifiProtect.mast.person', value: true },
      { path: 'unifiProtect.mast.lastMotion', value: '1970-01-01T00:00:00.000Z' }
    ])
    const update = { type: 'update', item: { ...add.item, end: 5000 } }
    expect(d.handle(update, 5000)).toEqual([
      { path: 'unifiProtect.mast.motion', value: false },
      { path: 'unifiProtect.mast.person', value: false }
    ])
  })

  it('ignores other events, unknown cameras and malformed messages', () => {
    const d = setup()
    expect(d.handle({ type: 'add', item: { id: 'r', type: 'ring', device: COCKPIT } }, 0)).toEqual(
      []
    )
    expect(d.handle(motionAdd('x', 'unknown', 0), 0)).toEqual([])
    expect(d.handle('nonsense', 0)).toEqual([])
    expect(d.handle({ type: 'add', item: null }, 0)).toEqual([])
  })

  it('drops an event whose end never came', () => {
    const d = setup()
    d.handle(motionAdd('e1', COCKPIT, 0), 0)
    expect(d.changes(MAX_EVENT_MS)).toEqual([])
    expect(d.changes(MAX_EVENT_MS + 1)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: false }
    ])
  })

  it('resends every value on refresh, the last motion too, expiring lost events first', () => {
    const d = setup()
    d.handle(motionAdd('e1', COCKPIT, 0), 0)
    expect(d.refresh(1000)).toEqual([
      { path: 'unifiProtect.cockpit.motion', value: true },
      { path: 'unifiProtect.mast.motion', value: false },
      { path: 'unifiProtect.mast.person', value: false },
      { path: 'unifiProtect.mast.vehicle', value: false },
      { path: 'unifiProtect.cockpit.lastMotion', value: '1970-01-01T00:00:00.000Z' }
    ])
    expect(d.refresh(MAX_EVENT_MS + 1)[0]).toEqual({
      path: 'unifiProtect.cockpit.motion',
      value: false
    })
  })

  it('turns everything off when the stream is lost', () => {
    const d = setup()
    d.handle(motionAdd('e1', COCKPIT, 0), 0)
    expect(d.clear(1000)).toEqual([{ path: 'unifiProtect.cockpit.motion', value: false }])
  })
})
