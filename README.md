# UniFi Protect for Signal K

Signal K server plugin that turns motion and smart detections from UniFi
Protect cameras into on/off Signal K paths, so rules (such as
[signalk-rules](https://www.npmjs.com/package/signalk-rules)) and
dashboards can act on them: switch the deck lights on when someone walks
through the cockpit at night, raise an alarm when the mast camera sees a
person at anchor.

It uses Protect's official Integration API with an API key. No UniFi
account password is needed and nothing on the console is changed.

## Paths

One set per camera, named after the camera (`Cockpit Aft facing` becomes
`cockpitAftFacing`):

| Path                                                     | Value                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `unifiProtect.<camera>.motion`                           | `true` while the camera reports motion or a smart detection                             |
| `unifiProtect.<camera>.person`, `.vehicle`, `.animal`, … | `true` while a smart detection of that type is open; only the types the camera supports |
| `unifiProtect.<camera>.lastMotion`                       | when the last detection started (ISO 8601)                                              |

Each path carries the camera's name as its display name. While the plugin
has no connection to Protect, every on/off path reads `false`: it cannot
see motion then. The paths are declared event driven, so the server's stale
data detection leaves them alone, and every value is sent again each minute
for consumers that expire old data themselves (signalk-rules). `lastMotion` has no value until
the first detection after the plugin starts.

Smart detections only arrive for the types switched on in Protect
(camera settings, _Smart Detections_).

## Setup

1. In UniFi OS (Cloud Key, UDM, NVR) open _Settings > Control Plane >
   Integrations_ and create an API key. Protect 6.1 or newer is needed.
2. In the plugin settings enter the key. Leave _Protect host_ empty and
   the plugin finds the console with Ubiquiti's device discovery (UDP
   broadcast on port 10001), as long as Signal K runs on the same network,
   in a container with host networking. With several consoles running
   Protect, the status lists them: enter the address of yours.

UniFi consoles use a self-signed certificate. The plugin trusts the one it
sees on the first connection and refuses any other afterwards, before it
sends the key. When the console gets a new certificate, the plugin status
shows its fingerprint; enter that in _Certificate fingerprint_ once you
know the change was yours.

## Example rule

In signalk-rules: _WHEN all of [Cockpit motion] [is true] and it is
[night] THEN [Deck lights] follows_, with _30 s before switching off_: at
night the lights go on with the first motion and off 30 s after the last.

![A signalk-rules rule switching the deck lights on motion seen by the cockpit camera at night](docs/screenshots/rule-cockpit-light.png)

## Development

`npm run build:all` runs lint, type check, build and tests.
