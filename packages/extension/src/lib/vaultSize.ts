import { isAdaptiveIcon, isLargeIcon, shrinkIcon } from '@/lib/icons'
import type { ManifestV1 } from '@/lib/types'
import { MANIFEST_SIZE_WARNING_THRESHOLD } from '@/lib/validation'

/** The API's limit on the encrypted manifest (config.manifest.maxSize) */
export const MANIFEST_MAX_SIZE = 5_000_000

/** XChaCha20-Poly1305 adds its tag to the JSON, and nothing else */
const ENCRYPTION_OVERHEAD = 16

/**
 * Size the manifest has once encrypted, as the API measures it
 */
export function getManifestSize(manifest: ManifestV1): number {
  return (
    new TextEncoder().encode(JSON.stringify(manifest)).length +
    ENCRYPTION_OVERHEAD
  )
}

/** Most icons to shrink in one save, so that it stays fast (about 0.3 s) */
const MAX_ICONS_PER_SAVE = 200

/** What a large icon takes once shrunk, rounded up */
const SHRUNK_ICON_LENGTH = 1_500

/** Bytes a text takes in the manifest */
const jsonSize = (text: string) =>
  new TextEncoder().encode(JSON.stringify(text)).length

/**
 * Replace large icons by small copies, the largest first. A vault over its
 * limit gets as many as it takes to fit, and then loses the icons that cannot
 * be shrunk, if it must: without this, nothing could be saved at all.
 *
 * Does not touch `updated_at`, so that it never wins over a real edit in a
 * merge. Returns the same object when there is nothing to do.
 */
export async function shrinkIcons(manifest: ManifestV1): Promise<ManifestV1> {
  const uses = new Map<string, number>()
  for (const { picture } of manifest.items) {
    if (isLargeIcon(picture)) uses.set(picture, (uses.get(picture) ?? 0) + 1)
  }
  if (uses.size === 0) return manifest

  let size = getManifestSize(manifest)
  const isOverLimit = () => size > MANIFEST_MAX_SIZE
  const replacements = new Map<string, string>()
  const replace = (icon: string, by: string) => {
    replacements.set(icon, by)
    size -= (jsonSize(icon) - jsonSize(by)) * uses.get(icon)!
  }

  const icons = [...uses.keys()].sort((a, b) => b.length - a.length)
  const unreadable: string[] = []
  let count = 0
  for (const icon of icons) {
    if (!isOverLimit()) {
      if (count >= MAX_ICONS_PER_SAVE) break
      if (isAdaptiveIcon(icon)) continue
    }
    count++
    const small = await shrinkIcon(icon)
    if (small === null) unreadable.push(icon)
    else if (small !== icon) replace(icon, small)
  }
  for (const icon of unreadable) {
    if (!isOverLimit()) break
    replace(icon, '')
  }

  if (replacements.size === 0) return manifest
  return {
    ...manifest,
    items: manifest.items.map((item) => {
      const picture = replacements.get(item.picture)
      return picture === undefined ? item : { ...item, picture }
    })
  }
}

/**
 * How full the vault is, in percent, or null while there is plenty of room.
 * Rounded down, so that 100 always means over the limit. Large icons count as
 * if they were shrunk already: saving does that before it runs out of room. The
 * trash does not count, as saving empties it as much as it must.
 */
export function getVaultFullness(manifest: ManifestV1): number | null {
  let size = getManifestSize({ ...manifest, trash: undefined })
  if (size < MANIFEST_SIZE_WARNING_THRESHOLD) return null
  for (const { picture } of manifest.items) {
    if (isLargeIcon(picture)) {
      size -= Math.max(0, picture.length - SHRUNK_ICON_LENGTH)
    }
  }
  if (size < MANIFEST_SIZE_WARNING_THRESHOLD) return null
  return Math.min(100, Math.floor((size / MANIFEST_MAX_SIZE) * 100))
}
