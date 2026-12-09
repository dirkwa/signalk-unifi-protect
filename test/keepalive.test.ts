import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { keepAlive } from '../src/protect-client.js'

let server: WebSocketServer | undefined

afterEach(() => {
  server?.close()
  server = undefined
})

async function connected(autoPong: boolean): Promise<WebSocket> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', autoPong })
  server = wss
  await new Promise<void>((resolve) => wss.once('listening', resolve))
  const { port } = wss.address() as AddressInfo
  const ws = new WebSocket(`ws://127.0.0.1:${String(port)}`)
  await new Promise<void>((resolve) => ws.once('open', resolve))
  return ws
}

describe('keepAlive', () => {
  it('keeps a socket that answers its pings', async () => {
    const ws = await connected(true)
    const timer = keepAlive(ws, 20)
    await new Promise((resolve) => setTimeout(resolve, 120))
    clearInterval(timer)
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
  })

  it('ends a socket that stopped answering', async () => {
    const ws = await connected(false)
    const closed = new Promise<void>((resolve) =>
      ws.once('close', () => {
        resolve()
      })
    )
    const timer = keepAlive(ws, 20)
    await closed
    clearInterval(timer)
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })
})
