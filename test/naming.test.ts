import { describe, expect, it } from 'vitest'
import { cameraKeys } from '../src/naming.js'

const camera = (id: string, name: string) => ({ id, name, smartDetectTypes: [] })

describe('cameraKeys', () => {
  it('turns camera names into camelCase path segments', () => {
    const keys = cameraKeys([
      camera('a1', 'Cockpit Aft facing'),
      camera('a2', 'Aft STB'),
      camera('a3', 'Viewport MasterCabin')
    ])
    expect([...keys.values()]).toEqual(['cockpitAftFacing', 'aftSTB', 'viewportMasterCabin'])
  })

  it('falls back to the camera id for duplicate or unusable names', () => {
    const keys = cameraKeys([
      camera('000000aaaaaa', 'Mast'),
      camera('000000bbbbbb', 'Mast'),
      camera('000000cccccc', '2nd deck'),
      camera('000000dddddd', '***')
    ])
    expect([...keys.values()]).toEqual([
      'cameraaaaaaa',
      'camerabbbbbb',
      'cameracccccc',
      'cameradddddd'
    ])
  })
})
