import { Type, type Static } from 'typebox'

export const ConfigSchema = Type.Object({
  host: Type.String({
    title: 'Protect host',
    description: 'Address of the UniFi console running Protect (Cloud Key, UDM, NVR)',
    default: ''
  }),
  apiKey: Type.String({
    title: 'API key',
    description: 'UniFi OS: Settings > Control Plane > Integrations > Create API key',
    default: ''
  }),
  // Optional: the admin form drops an empty text field, and a required one
  // would then fail validation on save.
  certificateFingerprint: Type.Optional(
    Type.String({
      title: 'Certificate fingerprint (SHA-256)',
      description:
        'Leave empty to trust the certificate seen on the first connection. Enter the fingerprint the plugin status shows after the console got a new certificate.',
      default: ''
    })
  )
})

export type Config = Static<typeof ConfigSchema>

// The server only uses schema defaults to seed the admin form; start()
// receives `{}` for a plugin that has never been configured.
export const DEFAULTS: Required<Config> = {
  host: '',
  apiKey: '',
  certificateFingerprint: ''
}
