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

/**
 * How full the vault is, in percent, or null while there is plenty of room.
 * Rounded down, so that 100 always means over the limit.
 */
export function getVaultFullness(manifest: ManifestV1): number | null {
  const size = getManifestSize(manifest)
  if (size < MANIFEST_SIZE_WARNING_THRESHOLD) return null
  return Math.min(100, Math.floor((size / MANIFEST_MAX_SIZE) * 100))
}
