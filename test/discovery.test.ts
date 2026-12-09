import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { findProtectConsoles, parseAnswer, servesProtect } from '../src/discovery.js'

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url))

function tlv(type: number, value: Buffer | string): Buffer {
  const data = typeof value === 'string' ? Buffer.from(value) : value
  const head = Buffer.alloc(3)
  head[0] = type
  head.writeUInt16BE(data.length, 1)
  return Buffer.concat([head, data])
}

function answer(version: number, ...fields: Buffer[]): Buffer {
  const body = Buffer.concat(fields)
  const head = Buffer.from([version, 0, 0, 0])
  head.writeUInt16BE(body.length, 2)
  return Buffer.concat([head, body])
}

describe('parseAnswer', () => {
  it('reads model and host name', () => {
    const packet = answer(
      1,
      tlv(0x02, Buffer.from([0, 1, 2, 3, 4, 5, 192, 168, 0, 247])),
      tlv(0x15, 'UCKP'),
      tlv(0x0b, 'UCK-G2-Plus'),
      tlv(0x0c, 'UCKP')
    )
    expect(parseAnswer(packet, '192.168.0.247')).toEqual({
      address: '192.168.0.247',
      model: 'UCKP',
      hostname: 'UCK-G2-Plus'
    })
  })

  it('falls back to the product name', () => {
    expect(parseAnswer(answer(2, tlv(0x0c, 'UDMPRO')), '10.0.0.1')?.model).toBe('UDMPRO')
  })

  it('ignores the probe itself, other versions and broken packets', () => {
    expect(parseAnswer(Buffer.from([1, 0, 0, 0]), '10.0.0.2')).toBeUndefined()
    expect(parseAnswer(answer(3, tlv(0x0b, 'x')), '10.0.0.2')).toBeUndefined()
    const truncated = answer(1, tlv(0x0b, 'host'))
    truncated.writeUInt16BE(40, 5)
    expect(parseAnswer(truncated, '10.0.0.2')).toBeUndefined()
    expect(parseAnswer(answer(1, tlv(0x0b, 'host')).subarray(0, 6), '10.0.0.2')).toBeUndefined()
  })
})

describe('findProtectConsoles', () => {
  it('keeps the devices that serve Protect', async () => {
    const devices = [
      { address: '10.0.0.1', model: 'U6-LR', hostname: 'ap' },
      { address: '10.0.0.2', model: 'UCK-G2-PLUS', hostname: 'ck' }
    ]
    const consoles = await findProtectConsoles(
      () => Promise.resolve(devices),
      (address) => Promise.resolve(address === '10.0.0.2')
    )
    expect(consoles).toEqual([devices[1]])
  })
})

describe('servesProtect', () => {
  let server: Server | undefined
  afterEach(() => {
    server?.close()
  })

  async function serve(status: number): Promise<string> {
    const s = createServer(
      { key: fixture('console.key'), cert: fixture('console.crt') },
      (req, res) => {
        expect(req.headers['x-api-key']).toBeUndefined()
        res.statusCode = req.url === '/proxy/protect/integration/v1/meta/info' ? status : 404
        res.end()
      }
    )
    server = s
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
    return `127.0.0.1:${String((s.address() as AddressInfo).port)}`
  }

  it('is true when the API asks for a key', async () => {
    expect(await servesProtect(await serve(401))).toBe(true)
  })

  it('is false for other web servers', async () => {
    expect(await servesProtect(await serve(404))).toBe(false)
  })

  it('is false when nothing listens', async () => {
    expect(await servesProtect('127.0.0.1:9')).toBe(false)
  })
})
