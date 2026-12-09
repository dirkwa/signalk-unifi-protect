import type { ServerAPI } from '@signalk/server-api'
import { Value } from 'typebox/value'
import { describe, expect, it, vi } from 'vitest'
import { ConfigSchema } from '../src/config.js'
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

  it('accepts settings saved without a certificate fingerprint', () => {
    expect(Value.Check(ConfigSchema, { host: '192.0.2.1', apiKey: 'key' })).toBe(true)
  })

  for (const certificateFingerprint of [undefined, null, '']) {
    it(`connects when the fingerprint is ${String(certificateFingerprint)}`, () => {
      const app = fakeApp()
      const plugin = createPlugin(app as unknown as ServerAPI)
      plugin.start({ host: '127.0.0.1:9', apiKey: 'key', certificateFingerprint }, () => undefined)
      expect(app.setPluginError).not.toHaveBeenCalled()
      expect(app.setPluginStatus).toHaveBeenCalledWith('Connecting to 127.0.0.1:9')
      void plugin.stop()
    })
  }
})
