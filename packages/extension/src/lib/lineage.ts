/**
 * Does the vault on the server include what this device has?
 *
 * Normally it does: every save goes on from the one before, so a higher version
 * has all changes of the lower ones, deletions included. There are two exceptions.
 * What the server then lacks was not deleted by anyone, and this device must keep it
 * (see undoRollback in lib/conflictResolution).
 */

import type { ManifestV1 } from '@/lib/types'

/** One saved state of the vault */
export type Revision = { version: number; etag: string | null }

/**
 * The ETag that a version has or had on the server, or null if it has no record of
 * that version
 */
export type FetchVersionEtag = (version: number) => Promise<string | null>

/**
 * @param server - What the server has now, decrypted
 * @param known - What this device last saw
 * @param fetchVersionEtag - Without it, only the versions are compared
 * @throws if the server could not be asked
 */
export async function includesRevision(
  server: Revision & { manifest: ManifestV1 },
  known: Revision,
  fetchVersionEtag?: FetchVersionEtag
): Promise<boolean> {
  // A backup was restored on the server, and it is still behind this device
  if (server.version < known.version) return false
  if (server.version === known.version) return server.etag === known.etag

  // An old version took the place of one that nobody could open, by a device that
  // could not know what this one has
  const { recovered } = server.manifest
  if (
    recovered &&
    known.version > recovered.from &&
    known.version <= recovered.over
  ) {
    return false
  }

  // A backup was restored, and other devices have saved enough since to get past
  // the version of this device. The server then has another version with that number.
  if (!known.etag || !fetchVersionEtag) return true
  const etag = await fetchVersionEtag(known.version)
  // No record: this version was replaced before the server kept records (older
  // servers never do). They start with what the server had at that time, so a
  // restored backup from before this version would have led to a record of it.
  return etag === null || etag === known.etag
}
