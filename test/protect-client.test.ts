import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { X509Certificate } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  CertificateChanged,
  normaliseFingerprint,
  ProtectClient,
  type Pin
} from '../src/protect-client.js'

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url))
const CERT = fixture('console.crt')
const OTHER_CERT = fixture('other.crt')
const KEY = 'test-api-key'

let server: Server | undefined
const seenKeys: (string | undefined)[] = []

afterEach(async () => {
  seenKeys.length = 0
  await new Promise<void>((resolve) => {
    if (server) {
      server.close(() => {
        resolve()
      })
    } else {
      resolve()
    }
  })
  server = undefined
})

async function console_(): Promise<string> {
  server = createServer({ key: fixture('console.key'), cert: CERT }, (req, res) => {
    seenKeys.push(req.headers['x-api-key'] as string | undefined)
    if (req.url === '/proxy/protect/integration/v1/cameras') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify([{ id: 'c1', name: 'Cockpit' }, { bogus: true }]))
      return
    }
    res.writeHead(404).end()
  })
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws, req) => {
    seenKeys.push(req.headers['x-api-key'] as string | undefined)
    ws.send(JSON.stringify({ type: 'add', item: { id: 'e1', type: 'motion', device: 'c1' } }))
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  return `127.0.0.1:${(server.address() as AddressInfo).port}`
}

function memoryPin(expected?: string): Pin & { trusted: string[] } {
  const trusted: string[] = []
  return {
    trusted,
    expected: () => expected ?? trusted[0],
    trust: (fp) => trusted.push(fp)
  }
}

const fingerprintOf = (pem: Buffer) => normaliseFingerprint(new X509Certificate(pem).fingerprint256)

describe('ProtectClient', () => {
  it('trusts the first certificate and reads cameras with the API key', async () => {
    const pin = memoryPin()
    const client = new ProtectClient(await console_(), KEY, pin)
    expect(await client.cameras()).toEqual([{ id: 'c1', name: 'Cockpit' }])
    expect(pin.trusted).toEqual([fingerprintOf(CERT)])
    expect(seenKeys).toEqual([KEY])
  })

  it('accepts the pinned certificate in any notation', async () => {
    const pinned = new X509Certificate(CERT).fingerprint256.toLowerCase()
    const client = new ProtectClient(await console_(), KEY, memoryPin(pinned))
    expect(await client.cameras()).toHaveLength(1)
  })

  it('refuses another certificate before sending the API key', async () => {
    const client = new ProtectClient(await console_(), KEY, memoryPin(fingerprintOf(OTHER_CERT)))
    await expect(client.cameras()).rejects.toBeInstanceOf(CertificateChanged)
    await expect(client.events()).rejects.toBeInstanceOf(CertificateChanged)
    expect(seenKeys).toEqual([])
  })

  it('streams events over the pinned connection', async () => {
    const client = new ProtectClient(await console_(), KEY, memoryPin())
    const ws = await client.events()
    const message = await new Promise<string>((resolve) => {
      ws.on('message', (data: Buffer) => {
        resolve(data.toString())
      })
    })
    ws.close()
    expect(JSON.parse(message)).toMatchObject({ type: 'add', item: { id: 'e1' } })
    expect(seenKeys).toEqual([KEY])
  })
})
