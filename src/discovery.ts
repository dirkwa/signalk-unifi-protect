import { createSocket } from 'node:dgram'
import { request } from 'node:https'
import { networkInterfaces } from 'node:os'

/** Ubiquiti's device discovery: a broadcast probe that every UniFi device answers. */
export const DISCOVERY_PORT = 10001
const PROBE = Buffer.from([0x01, 0x00, 0x00, 0x00])
const LISTEN_MS = 3_000
const CHECK_TIMEOUT_MS = 5_000
const PROTECT_INFO = '/proxy/protect/integration/v1/meta/info'

const TLV_HOSTNAME = 0x0b
const TLV_PRODUCT = 0x0c
const TLV_MODEL_V1 = 0x14
const TLV_MODEL_V2 = 0x15

export interface UnifiDevice {
  address: string
  model: string
  hostname: string
}

/** One answer to the probe; undefined for anything that is not one. */
export function parseAnswer(packet: Buffer, address: string): UnifiDevice | undefined {
  const version = packet[0]
  if (packet.length < 4 || (version !== 1 && version !== 2)) {
    return undefined
  }
  const length = packet.readUInt16BE(2)
  // Our own probe, heard on the broadcast, carries no fields.
  if (length === 0 || packet.length !== length + 4) {
    return undefined
  }
  const fields = new Map<number, string>()
  let pos = 4
  while (pos + 3 <= packet.length) {
    const type = packet[pos] ?? 0
    const size = packet.readUInt16BE(pos + 1)
    pos += 3
    if (pos + size > packet.length) {
      return undefined
    }
    fields.set(type, packet.toString('utf8', pos, pos + size))
    pos += size
  }
  return {
    address,
    model:
      fields.get(TLV_MODEL_V2) ?? fields.get(TLV_MODEL_V1) ?? fields.get(TLV_PRODUCT) ?? 'UniFi',
    hostname: fields.get(TLV_HOSTNAME) ?? ''
  }
}

function broadcastAddresses(): string[] {
  const addresses = new Set(['255.255.255.255'])
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue
      }
      const ip = entry.address.split('.').map(Number)
      const mask = entry.netmask.split('.').map(Number)
      addresses.add(ip.map((part, i) => (part | (~(mask[i] ?? 0) & 255)) & 255).join('.'))
    }
  }
  return [...addresses]
}

/** The UniFi devices that answer the probe within `listenMs`. */
export async function findUnifiDevices(listenMs = LISTEN_MS): Promise<UnifiDevice[]> {
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  const found = new Map<string, UnifiDevice>()
  socket.on('message', (packet, rinfo) => {
    const device = parseAnswer(packet, rinfo.address)
    if (device !== undefined) {
      found.set(device.address, device)
    }
  })
  // Every error ends up here: from bind, and from a socket that fails later.
  let failure: Error | undefined
  socket.on('error', (err) => {
    failure ??= err
  })
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(0, () => {
        socket.off('error', reject)
        resolve()
      })
    })
    socket.setBroadcast(true)
    const addresses = broadcastAddresses()
    let failedSends = 0
    let lastSendError: Error | undefined
    for (const address of addresses) {
      // A network that is down fails its own broadcast only; the others go on.
      socket.send(PROBE, DISCOVERY_PORT, address, (err) => {
        if (err) {
          failedSends++
          lastSendError = err
        }
      })
    }
    await new Promise((resolve) => setTimeout(resolve, listenMs))
    if (failedSends === addresses.length && lastSendError !== undefined) {
      throw lastSendError
    }
    if (failure !== undefined && found.size === 0) {
      throw failure
    }
  } finally {
    socket.close()
  }
  return [...found.values()]
}

/**
 * Whether the device serves Protect's Integration API. Asked without the key,
 * which only the console it was made on may see: the API answers 401 then.
 */
export function servesProtect(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const { hostname, port } = new URL(`https://${address}`)
    const req = request(
      {
        host: hostname.replace(/^\[|\]$/g, ''),
        port: port === '' ? 443 : Number(port),
        path: PROTECT_INFO,
        rejectUnauthorized: false,
        timeout: CHECK_TIMEOUT_MS
      },
      (res) => {
        res.resume()
        resolve(res.statusCode === 401 || res.statusCode === 200)
      }
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => {
      resolve(false)
    })
    req.end()
  })
}

/** The UniFi consoles on the network that run Protect. */
export async function findProtectConsoles(
  find: () => Promise<UnifiDevice[]> = findUnifiDevices,
  check: (address: string) => Promise<boolean> = servesProtect
): Promise<UnifiDevice[]> {
  const devices = await find()
  const serving = await Promise.all(devices.map((d) => check(d.address)))
  return devices.filter((_, i) => serving[i])
}
