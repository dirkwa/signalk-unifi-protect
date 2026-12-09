import { Type, type Static } from 'typebox'

export const ConfigSchema = Type.Object({
  // Optional: the admin form drops an empty text field, and a required one
  // would then fail validation on save.
  host: Type.Optional(
    Type.String({
      title: 'Protect host',
      description:
        'Address of the UniFi console running Protect (Cloud Key, UDM, NVR). Leave empty to find it on the network.',
      default: ''
    })
  ),
  apiKey: Type.String({
    title: 'API key',
    description: 'UniFi OS: Settings > Control Plane > Integrations > Create API key',
    default: ''
  }),
  certificateFingerprint: Type.Optional(
    Type.String({
      title: 'Certificate fingerprint (SHA-256)',
      description:
        'Leave empty to trust the certificate seen on the first connection. Enter the fingerprint the plugin status shows after the console got a new certificate.',
      default: ''
    })
  ),
  liveVideo: Type.Optional(
    Type.Boolean({
      title: 'Live video',
      description:
        'Show the cameras live in Freeboard and other chartplotters. Runs go2rtc in a container through the signalk-container plugin, and turns on RTSPS streams in Protect for the cameras watched.',
      default: false
    })
  ),
  go2rtcApiPort: Type.Optional(
    Type.Integer({
      title: 'go2rtc API port',
      description: 'Local port for go2rtc, reached from this computer only',
      minimum: 1024,
      maximum: 65535,
      default: 1984
    })
  ),
  webrtcPort: Type.Optional(
    Type.Integer({
      title: 'WebRTC port',
      description: 'TCP and UDP port browsers on the boat network receive the video on',
      minimum: 1024,
      maximum: 65535,
      default: 8555
    })
  )
})

export type Config = Static<typeof ConfigSchema>

// The server only uses schema defaults to seed the admin form; start()
// receives `{}` for a plugin that has never been configured.
export const DEFAULTS: Required<Config> = {
  host: '',
  apiKey: '',
  certificateFingerprint: '',
  liveVideo: false,
  go2rtcApiPort: 1984,
  webrtcPort: 8555
}
