# UniFi Protect for Signal K

Signal K server plugin: motion and smart detections from UniFi Protect's
official Integration API (API key, `X-API-KEY`) as on/off paths.

## Module map (`src/`)

- `index.ts` — plugin lifecycle; camera list, the event stream and
  reconnecting with backoff; publishes values and meta.
- `config.ts` — TypeBox `ConfigSchema` and `DEFAULTS`.
- `protect-client.ts` — HTTPS and WebSocket to
  `/proxy/protect/integration/v1`, on a TLS socket whose certificate is
  checked against the pinned fingerprint before the key is sent.
- `detections.ts` — pure: the event stream (`add` at the start, `update`
  with `end`) to path values per camera.
- `discovery.ts` — finds the console when no host is set: Ubiquiti's
  discovery broadcast (UDP 10001), then which device answers Protect's API
  without the key.
- `naming.ts` — the path segment per camera from its name.
- `event-paths.ts` — declares the published paths event driven
  (`setDefaultMetadata`, `updateContract: 'event'`), so the server's stale
  data detection never blanks them.
- `live.ts` — go2rtc in a container (signalk-container-helper's
  `ManagedContainer`, host network, config inline on its command line):
  streams registered with `PATCH /api/streams`, WebRTC answers, MP4 piped.
- `live-routes.ts` — the read-only routes the camera page uses:
  `/cameras`, `/live/<camera>/webrtc`, `/live/<camera>/stream.mp4`.
- `manifest.ts` — the Plotter Extensions manifest: the camera panel
  (window and split-screen pane) and its toolbar button.
- `assets.ts` — the built camera page, served from memory at
  `/plotterext/signalk-unifi-protect/`.

`web/` is the camera page (plain TypeScript, built by
`vite.web.config.ts` into `public/`, its own `tsconfig.json`); its pure parts
are in `cameras-model.ts`, tested in `web/test/`.

## Contracts

- **Paths** `unifiProtect.<camera>.motion|<smartDetectType>|lastMotion`
  are what rules and dashboards use: renaming one is a breaking change.
- Values are `false`, never missing, while the stream is down.

## Gotchas

- Schema defaults are not applied at runtime: `start()` merges `DEFAULTS`.
- No install scripts; runtime dependencies stay pure JS (`typebox`, `ws`,
  `signalk-container-helper`).
- go2rtc's config is given inline, so `PUT /api/streams` (which also saves
  the config) answers 400: use `PATCH`.
- The camera page's URL is not under `/plugins/<id>` (admin only); its API
  routes are, opened to read-only users with `router.access('readonly')`.
- ESM: relative imports carry `.js`; the entry is
  `export default function (app)`.
- The test certificates in `test/fixtures/` are throwaway, for the local
  HTTPS server the client tests run against.

## Commands

- `npm run format`, `npm run ci-lint`, `npm run typecheck`, `npm run build`,
  `npm test`; `npm run build:all` runs them all, before every commit.

## Workflow

- Conventional commits and PR titles: `<type>(<scope>): <subject>`.
- One logical change per PR. Never bump the version by hand; release-please.
- Branch names use hyphens, no `/`.
- No AI attribution in commits or PRs.
