export interface CameraInfo {
  id: string
  name: string
  smartDetectTypes: readonly string[]
}

function camelCase(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w.length > 0)
  return words
    .map((w, i) =>
      i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1)
    )
    .join('')
}

/**
 * Path segment per camera, from its name so paths read naturally in rules.
 * Two cameras with the same name, or a name without letters, fall back to the
 * end of the camera id, which never changes.
 */
export function cameraKeys(cameras: readonly CameraInfo[]): Map<string, string> {
  const byKey = new Map<string, string[]>()
  for (const camera of cameras) {
    const key = camelCase(camera.name)
    byKey.set(key, [...(byKey.get(key) ?? []), camera.id])
  }
  const keys = new Map<string, string>()
  for (const camera of cameras) {
    const key = camelCase(camera.name)
    const unique = key !== '' && /^[a-z]/.test(key) && byKey.get(key)?.length === 1
    keys.set(camera.id, unique ? key : `camera${camera.id.slice(-6)}`)
  }
  return keys
}
