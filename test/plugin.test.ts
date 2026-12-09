import type { ServerAPI } from '@signalk/server-api'
import { describe, expect, it, vi } from 'vitest'
import createPlugin from '../src/index.js'

function fakeApp() {
  return {
    handleMessage: vi.fn(),
    setPluginStatus: vi.fn(),
    setPluginError: vi.fn(),
    debug: vi.fn(),
    getDataDirPath: () => '/nonexistent'
  }
}

describe('plugin', () => {
  it('asks for host and key when started unconfigured', () => {
    const app = fakeApp()
    const plugin = createPlugin(app as unknown as ServerAPI)
    plugin.start({}, () => undefined)
    expect(app.setPluginError).toHaveBeenCalledWith('Set the Protect host and an API key')
    void plugin.stop()
    expect(app.handleMessage).not.toHaveBeenCalled()
  })
})
