import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

let sendError: Error | null = null

class FakeSocket extends EventEmitter {
  closed = false
  bind(_port: number, done: () => void) {
    done()
  }
  setBroadcast() {
    return undefined
  }
  send(_msg: Buffer, _port: number, _address: string, done: (err: Error | null) => void) {
    queueMicrotask(() => {
      done(sendError)
    })
  }
  close() {
    this.closed = true
  }
}

const sockets: FakeSocket[] = []
vi.mock('node:dgram', () => ({
  createSocket: () => {
    const socket = new FakeSocket()
    sockets.push(socket)
    return socket
  }
}))

const { findUnifiDevices } = await import('../src/discovery.js')

describe('findUnifiDevices', () => {
  it('rejects when no broadcast could be sent, and closes its socket', async () => {
    sendError = Object.assign(new Error('send ENETUNREACH'), { code: 'ENETUNREACH' })
    await expect(findUnifiDevices(10)).rejects.toThrow('ENETUNREACH')
    expect(sockets.at(-1)?.closed).toBe(true)
  })

  it('turns a later socket error into a rejection, not an uncaught exception', async () => {
    sendError = null
    const searching = findUnifiDevices(20)
    await new Promise((resolve) => setTimeout(resolve, 0))
    sockets.at(-1)?.emit('error', new Error('socket gone'))
    await expect(searching).rejects.toThrow('socket gone')
    expect(sockets.at(-1)?.closed).toBe(true)
  })
})
