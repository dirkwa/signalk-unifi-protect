import type { ServerAPI } from '@signalk/server-api'

type MetadataApp = Pick<ServerAPI, 'error'> & Partial<Pick<ServerAPI, 'setDefaultMetadata'>>

/**
 * Declares paths as event driven in the server's stored metadata, so its
 * stale data detection never blanks a value that only changes on an event:
 * silence means unchanged. Each path once, again after a failure; servers without
 * `setDefaultMetadata` are left alone.
 */
export function eventPathDeclarer(app: MetadataApp): (paths: readonly string[]) => void {
  const declared = new Set<string>()
  return (paths) => {
    const setDefaultMetadata = app.setDefaultMetadata?.bind(app)
    const fresh = paths.filter((path) => !declared.has(path))
    if (setDefaultMetadata === undefined || fresh.length === 0) {
      return
    }
    for (const path of fresh) {
      declared.add(path)
    }
    void (async () => {
      for (const path of fresh) {
        try {
          await setDefaultMetadata(path, { updateContract: 'event' })
        } catch (err) {
          declared.delete(path)
          app.error(`Could not set metadata for ${path}: ${String(err)}`)
        }
      }
    })()
  }
}
