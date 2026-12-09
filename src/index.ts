import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Path, Plugin, ServerAPI } from '@signalk/server-api'
import { loadAssets, type Asset } from './assets.js'
import type WebSocket from 'ws'
import { ConfigSchema, DEFAULTS, type Config } from './config.js'
import { findProtectConsoles } from './discovery.js'
import { eventPathDeclarer } from './event-paths.js'
import { Detections, type PathMeta, type PathUpdate } from './detections.js'
import { Go2rtc } from './live.js'
import { ASSET_BASE, PLUGIN_ID, buildManifest } from './manifest.js'
import { registerLiveRoutes, type Registrar } from './live-routes.js'
import {
  CertificateChanged,
  ProtectClient,
  keepAlive,
  type Pin,
  type StreamQuality
} from './protect-client.js'

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url))
const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url))
const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 60_000
/** Resends every value, and drops a motion event whose end Protect never sent. */
const REFRESH_MS = 60_000
const KEEPALIVE_MS = 30_000

/** A failure retrying cannot mend: the user has to choose. */
class HostNeeded extends Error {}

/** The express app the server hands plugins; ServerAPI leaves `use` out. */
type App = ServerAPI & {
  use?: (
    path: string,
    handler: (
      req: { path: string; method: string },
      res: { type(type: string): { send(body: Buffer): unknown } },
      next: () => void
    ) => void
  ) => void
}

function packageVersion(): string {
  const pkg: unknown = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'))
  const version = (pkg as { version?: unknown }).version
  return typeof version === 'string' ? version : '0.0.0'
}

/** The plugin router; `access` opens a route to read-only users on servers that have it. */
interface PluginRouter extends Registrar {
  access?: (level: 'readonly' | 'readwrite') => Registrar
}

interface Target {
  /** Empty to find the console on the network. */
  host: string
  apiKey: string
  pin: Pin
}

function withDefaults(saved: object): Required<Config> {
  const config: Record<string, unknown> = { ...DEFAULTS }
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = (saved as Record<string, unknown>)[key]
    if (typeof value === typeof fallback) {
      config[key] = value
    }
  }
  return config as Required<Config>
}

function filePin(file: string, configured: string, onTrust: (fp: string) => void): Pin {
  return {
    expected() {
      if (configured.trim() !== '') {
        return configured
      }
      try {
        const stored = readFileSync(file, 'utf8').trim()
        return stored === '' ? undefined : stored
      } catch {
        return undefined
      }
    },
    trust(fingerprint) {
      writeFileSync(file, fingerprint + '\n')
      onTrust(fingerprint)
    }
  }
}

export default function (app: App): Plugin {
  // Bumped on every start and stop, so work begun by an earlier start ends.
  let generation = 0
  let socket: WebSocket | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let sweepTimer: ReturnType<typeof setInterval> | undefined
  let detections = new Detections()
  /** The client of the last successful connection, for the camera streams. */
  let client: ProtectClient | undefined
  let go2rtc: Go2rtc | undefined
  let liveReason = 'Live video is off in the plugin settings'
  let running = false
  let assets = new Map<string, Asset>()
  let mounted = false
  let registered = false
  const manifest = buildManifest(packageVersion())

  function mountPage(): void {
    if (mounted || !app.use) {
      return
    }
    mounted = true
    // express cannot unmount a route, so a stopped plugin answers 404.
    app.use(ASSET_BASE, (req, res, next) => {
      const asset = running ? assets.get(req.path) : undefined
      if (!asset || (req.method !== 'GET' && req.method !== 'HEAD')) {
        next()
        return
      }
      res.type(asset.type).send(asset.body)
    })
  }

  function registerExtension(): void {
    if (registered) {
      return
    }
    registered = true
    app.registerResourceProvider({
      type: 'plotterExtensions',
      methods: {
        listResources: () =>
          Promise.resolve(running && go2rtc !== undefined ? { [PLUGIN_ID]: manifest } : {}),
        getResource: (id: string) =>
          running && go2rtc !== undefined && id === PLUGIN_ID
            ? Promise.resolve(manifest)
            : Promise.reject(new Error(`No such plotterExtensions resource: ${id}`)),
        setResource: () => Promise.reject(new Error(`${PLUGIN_ID} is read-only`)),
        deleteResource: () => Promise.reject(new Error(`${PLUGIN_ID} is read-only`))
      }
    })
  }

  function publish(updates: PathUpdate[]): void {
    if (updates.length === 0) {
      return
    }
    app.handleMessage(PLUGIN_ID, {
      updates: [{ values: updates.map(({ path, value }) => ({ path: path as Path, value })) }]
    })
  }

  const declareEventPaths = eventPathDeclarer(app)

  function publishMeta(meta: PathMeta[]): void {
    if (meta.length === 0) {
      return
    }
    declareEventPaths(meta.map(({ path }) => path))
    app.handleMessage(PLUGIN_ID, {
      updates: [
        {
          meta: meta.map(({ path, displayName, description }) => ({
            path: path as Path,
            value: { displayName, description }
          }))
        }
      ]
    })
  }

  function rawText(data: WebSocket.RawData): string {
    if (Array.isArray(data)) {
      return Buffer.concat(data).toString('utf8')
    }
    return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8')
  }

  function startLive(ports: { api: number; webrtc: number }): void {
    const run = generation
    const live = new Go2rtc(app, PLUGIN_ID, ports)
    go2rtc = live
    liveReason = 'Live video is starting'
    live
      .start()
      .then(() => {
        if (run === generation) {
          liveReason = ''
        }
      })
      .catch((err: unknown) => {
        if (run === generation) {
          liveReason = 'Live video could not start, see the server log'
          app.error(
            `Live video could not start: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      })
  }

  /** The configured host, or the one console on the network that runs Protect. */
  async function locate(configured: string): Promise<string> {
    if (configured !== '') {
      return configured
    }
    const consoles = await findProtectConsoles()
    const [only] = consoles
    if (only === undefined) {
      throw new Error(
        'No UniFi console running Protect answered on this network; set the Protect host'
      )
    }
    if (consoles.length > 1) {
      const list = consoles
        .map((c) => [c.hostname, c.model, c.address].filter((part) => part !== '').join(' '))
        .join(', ')
      throw new HostNeeded(`Several UniFi consoles answer (${list}); set the Protect host`)
    }
    app.debug(`Found ${only.model} ${only.hostname} at ${only.address}`)
    return only.address
  }

  async function connect(target: Target, retryMs: number): Promise<void> {
    const run = generation
    const current = (): boolean => run === generation
    const retry = (why: string, quietly = false): void => {
      if (!current()) {
        return
      }
      const text = `${why}; retrying in ${Math.round(retryMs / 1000)} s`
      if (quietly) {
        app.setPluginStatus(text)
      } else {
        app.setPluginError(text)
      }
      retryTimer = setTimeout(() => {
        void connect(target, Math.min(retryMs * 2, RETRY_MAX_MS))
      }, retryMs)
    }

    try {
      const host = await locate(target.host)
      if (!current()) {
        return
      }
      app.setPluginStatus(`Connecting to ${host}`)
      const attempt = new ProtectClient(host, target.apiKey, target.pin)
      const cameras = await attempt.cameras()
      if (!current()) {
        return
      }
      publishMeta(
        detections.setCameras(
          cameras.map((c) => ({
            id: c.id,
            name: c.name,
            smartDetectTypes: c.featureFlags?.smartDetectTypes ?? []
          }))
        )
      )
      publish(detections.changes(Date.now()))

      client = attempt
      const ws = await attempt.events()
      if (!current()) {
        ws.terminate()
        return
      }
      socket = ws
      let opened = false
      const keepalive = keepAlive(ws, KEEPALIVE_MS)
      ws.on('open', () => {
        opened = true
        retryMs = RETRY_MIN_MS
        app.setPluginStatus(`Watching ${cameras.length} cameras`)
      })
      ws.on('message', (data: WebSocket.RawData) => {
        let message: unknown
        try {
          message = JSON.parse(rawText(data))
        } catch {
          return
        }
        publish(detections.handle(message, Date.now()))
      })
      let lastError = ''
      ws.on('error', (err) => {
        lastError = err.message
      })
      ws.on('close', (code) => {
        clearInterval(keepalive)
        if (socket === ws) {
          socket = undefined
          publish(detections.clear(Date.now()))
          // A stream that was up and drops is reconnected at once; only a
          // reconnect that fails is an error.
          retry(`Event stream closed (${lastError === '' ? String(code) : lastError})`, opened)
        }
      })
    } catch (err) {
      if (!current()) {
        return
      }
      if (err instanceof HostNeeded) {
        app.setPluginError(err.message)
        return
      }
      if (err instanceof CertificateChanged) {
        app.setPluginError(
          `${err.message}. If you renewed it, enter that fingerprint in the plugin settings.`
        )
        return
      }
      retry(err instanceof Error ? err.message : String(err))
    }
  }

  return {
    id: PLUGIN_ID,
    name: 'UniFi Protect',
    description: 'Motion and smart detections from UniFi Protect cameras',
    schema: () => ConfigSchema,

    start(partial: object) {
      // The server does not apply schema defaults at runtime.
      const config = withDefaults(partial)
      if (config.apiKey.trim() === '') {
        app.setPluginError('Set an API key')
        return
      }
      generation++
      detections = new Detections()
      const pin = filePin(
        join(app.getDataDirPath(), 'certificate-fingerprint'),
        config.certificateFingerprint,
        (fingerprint) => {
          app.debug(`Trusting the console's certificate ${fingerprint}`)
        }
      )
      running = true
      if (config.liveVideo) {
        startLive({ api: config.go2rtcApiPort, webrtc: config.webrtcPort })
        mountPage()
        registerExtension()
        loadAssets(PUBLIC_DIR)
          .then((loaded) => {
            assets = loaded
          })
          .catch((err: unknown) => {
            app.error(`Camera page missing: ${err instanceof Error ? err.message : String(err)}`)
          })
      }
      sweepTimer = setInterval(() => {
        publish(detections.refresh(Date.now()))
      }, REFRESH_MS)
      const host = config.host.trim()
      app.setPluginStatus(host === '' ? 'Looking for the Protect console' : `Connecting to ${host}`)
      void connect({ host, apiKey: config.apiKey.trim(), pin }, RETRY_MIN_MS)
    },

    async stop(options?: { reason?: string }) {
      generation++
      running = false
      client = undefined
      const live = go2rtc
      go2rtc = undefined
      liveReason = 'Live video is off in the plugin settings'
      clearTimeout(retryTimer)
      clearInterval(sweepTimer)
      const ws = socket
      socket = undefined
      ws?.terminate()
      publish(detections.clear(Date.now()))
      await live?.stop(options)
    },

    registerWithRouter(router: unknown) {
      const r = router as PluginRouter
      registerLiveRoutes(r.access ? r.access('readonly') : r, {
        cameras: () => detections.list(),
        liveState: () => ({
          ready: go2rtc !== undefined && liveReason === '' && client !== undefined,
          reason:
            client === undefined && liveReason === '' ? 'Not connected to Protect' : liveReason
        }),
        stream: async (camera, quality: StreamQuality) => {
          const live = go2rtc
          const protect = client
          if (live === undefined || protect === undefined) {
            throw new Error('Live video is not running')
          }
          const name = `${camera.key}-${quality}`
          const url = await protect.rtspsStream(camera.id, quality)
          // A restart meanwhile may have a new go2rtc on the same port, or
          // another console: this lookup must not register its stream there.
          if (go2rtc !== live || client !== protect) {
            throw new Error('Live video restarted')
          }
          await live.ensureStream(name, url)
          return name
        },
        answer: (stream, offer) => {
          if (go2rtc === undefined) {
            return Promise.reject(new Error('Live video is not running'))
          }
          return go2rtc.answer(stream, offer)
        },
        pipeMp4: (stream, res) => {
          if (go2rtc === undefined) {
            res.statusCode = 503
            res.end()
            return
          }
          go2rtc.pipeMp4(stream, res)
        },
        error: (text) => {
          app.error(text)
        }
      })
    }
  }
}
