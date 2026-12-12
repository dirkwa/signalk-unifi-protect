# UniFi Protect for Signal K

Signal K server plugin that turns motion and smart detections from UniFi
Protect cameras into on/off Signal K paths, so rules (such as
[signalk-rules](https://www.npmjs.com/package/signalk-rules)) and
dashboards can act on them: switch the deck lights on when someone walks
through the cockpit at night, raise an alarm when the mast camera sees a
person at anchor.

It uses Protect's official Integration API with an API key. No UniFi
account password is needed. Motion detection changes nothing on the
console; with live video on, watching a camera turns on the RTSPS stream
of the chosen quality in Protect if it is off (see below).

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

## Live video

With _Live video_ on, the plugin shows the cameras live in Freeboard-SK
and other chartplotters with Plotter Extensions: a _Cameras_ button opens
them in a window over the chart, and the split screen offers them beside
it. A bar on top chooses the camera; _Follow motion_ switches to the
camera that sees motion and stays on it for 10 s after the motion ends.

The video comes from [go2rtc](https://github.com/AlexxIT/go2rtc), which
the plugin runs in a container through the
[signalk-container](https://www.npmjs.com/package/signalk-container)
plugin. go2rtc passes the camera's stream through without re-encoding it,
so it needs little CPU. Browsers on the boat's network receive it over
WebRTC (port 8555 TCP and UDP, about 0.3 s behind); where WebRTC cannot
connect, for example from outside the boat, the page plays an MP4 stream
through Signal K instead, about a second behind. The go2rtc API listens on
this computer only; everyone who may read Signal K data may watch.

For the cameras watched, the plugin turns on Protect's RTSPS stream of the
chosen quality (medium or high), the same as _Settings > Advanced > RTSPS_
on the camera. go2rtc reads it without checking the console's
certificate. Browsers play H.264 everywhere; for a camera with _Enhanced
encoding_ (H.265) switched on, turn it off in Protect. Until then the page
tries the MP4 stream, which some browsers can play, and where that fails
too, says so instead of showing a black picture and dims the camera's
button; _Follow motion_ goes back to the camera it came from and, while the
window stays open, passes that camera by.

## Example rule

In signalk-rules: _WHEN all of [Cockpit motion] [is true] and it is
[night] THEN [Deck lights] follows_, with _30 s before switching off_: at
night the lights go on with the first motion and off 30 s after the last.

![A signalk-rules rule switching the deck lights on motion seen by the cockpit camera at night](docs/screenshots/rule-cockpit-light.png)

## Development

`npm run build:all` runs lint, type check, build and tests.
