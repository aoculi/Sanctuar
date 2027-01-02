/**
 * Earlier versions of the vault, kept by the server (packages/api/README.md, "Vault
 * history") and only readable here.
 *
 * Restoring one saves its content as a new version, like any other change. So what
 * was there before stays in the history, other devices merge it as usual, and the
 * server never knows that it was a restore.
 */

import type { VaultHistoryEntry, VaultKeysResponse } from '@/api/vault-api'
import type { StoredManifestData } from '@/components/hooks/providers/useManifestProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, zeroize } from '@/lib/crypto'
import { UnconfirmedSaveError } from '@/lib/errors'
import { includesRevision } from '@/lib/lineage'
import {
  decryptManifest,
  hasStatus,
  isUnreadable,
  saveManifest,
  UnreadableVaultError,
  VaultFullError,
  type EncryptedManifest,
  type SaveManifestApi,
  type SaveManifestResult
} from '@/lib/manifest'
import { findOldKey, openOldKeys } from '@/lib/oldKeys'
import { getStorageItem } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'
import type { KeystoreData } from '@/lib/unlock'

export type HistoryApi = SaveManifestApi & {
  fetchHistory: () => Promise<VaultHistoryEntry[] | null>
  fetchVersion: (version: number) => Promise<EncryptedManifest>
  /** null if the server cannot change vault keys */
  fetchKeys: () => Promise<VaultKeysResponse | null>
}

/** The server has a vault that opens, where this expected one that does not */
export class VaultChangedError extends Error {
  constructor() {
    super(
      'The vault on the server can be opened again, so nothing was restored. Another device may have repaired it.'
    )
    this.name = 'VaultChangedError'
  }
}

export class NothingToRestoreError extends Error {
  constructor() {
    super(
      'The server has no version of your vault that can be opened. Nothing was changed. Do not sign out on your other devices: they may still have a copy.'
    )
    this.name = 'NothingToRestoreError'
  }
}

/** What to tell the user when restoring, or looking at a version, failed */
export function getRestoreError(error: unknown): string {
  if (isUnreadable(error)) return 'This version cannot be opened.'
  if (hasStatus(error, 404)) return 'The server no longer has this version.'
  if (hasStatus(error, 429)) {
    return 'The vault was saved too many times in the last minute, maybe by someone else. Try again in a minute.'
  }
  if (
    error instanceof VaultChangedError ||
    error instanceof UnconfirmedSaveError ||
    error instanceof NothingToRestoreError ||
    error instanceof VaultFullError ||
    error instanceof UnreadableVaultError
  ) {
    return error.message
  }
  return 'That did not work. Check your connection and try again.'
}

export type VaultContents = {
  bookmarks: number
  collections: number
  tags: number
}

export const countContents = (manifest: ManifestV1): VaultContents => ({
  bookmarks: manifest.items.length,
  collections: manifest.collections?.length ?? 0,
  tags: manifest.tags?.length ?? 0
})

export type RestorePreview = {
  contents: VaultContents
  /** Compared with what the server has now, if that opens */
  changes: {
    /** Bookmarks that come back */
    added: number
    /** Bookmarks that will be gone */
    removed: number
  } | null
}

const countMissing = (from: ManifestV1, items: ManifestV1['items']) => {
  const ids = new Set(from.items.map(({ id }) => id))
  return items.filter(({ id }) => !ids.has(id)).length
}

/** Opens a version on this device, and keeps nothing of it but these numbers */
export async function inspectVersion(
  version: number,
  api: HistoryApi
): Promise<VaultContents> {
  return countContents((await openVersion(version, api)).manifest)
}

/** What restoring a version would do, also to what other devices saved since */
export async function previewRestore(
  version: number,
  api: HistoryApi
): Promise<RestorePreview> {
  const [{ manifest }, current] = await Promise.all([
    openVersion(version, api),
    fetchCurrent(api)
  ])
  return {
    contents: countContents(manifest),
    changes: current.manifest && {
      added: countMissing(current.manifest, manifest.items),
      removed: countMissing(manifest, current.manifest.items)
    }
  }
}

/** What the server has now. `manifest` is null if it does not open */
type Current = { version: number; etag: string; manifest: ManifestV1 | null }

async function fetchCurrent(api: HistoryApi): Promise<Current> {
  const { version, etag, ...encrypted } = await api.fetch()
  const manifest = await decryptManifest({ version, ...encrypted }).catch(
    (error) => {
      if (isUnreadable(error)) return null
      throw error
    }
  )
  return { version, etag, manifest }
}

/** How many times to try again when something unreadable is saved meanwhile */
const MAX_ATTEMPTS = 5

/**
 * Save a manifest in place of one that does not open. There is nothing to merge
 * with, so this stops if it turns out that there is by now.
 * @param from - The version that it has all changes of
 */
async function replaceUnreadable(
  manifest: ManifestV1,
  from: number,
  current: Current,
  api: HistoryApi
): Promise<SaveManifestResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await saveManifest(
        {
          manifest: {
            ...manifest,
            // With those of earlier repairs: a device may not have seen them yet
            recovered: [
              ...(manifest.recovered ?? []),
              { from, over: current.version }
            ]
          },
          etag: current.etag,
          serverVersion: current.version
        },
        api
      )
    } catch (error) {
      if (!hasStatus(error, 409) || attempt === MAX_ATTEMPTS) throw error
    }
    current = await fetchCurrent(api)
    if (current.manifest) throw new VaultChangedError()
  }
}

type Target = EncryptedManifest & { manifest: ManifestV1 }

async function openVersion(version: number, api: HistoryApi): Promise<Target> {
  const encrypted = await api.fetchVersion(version)
  try {
    return { ...encrypted, manifest: await decryptManifest(encrypted) }
  } catch (error) {
    if (!isUnreadable(error)) throw error
    const oldMak = await findOldMak(version, api)
    if (!oldMak) throw error
    return { ...encrypted, manifest: await decryptManifest(encrypted, oldMak) }
  }
}

/** The key of a version from before a password change, if it is from before one */
async function findOldMak(
  version: number,
  api: HistoryApi
): Promise<string | undefined> {
  const keystore = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)
  const keys = await api.fetchKeys()
  if (!keystore || !keys) return undefined
  const mak = base64ToUint8Array(keystore.mak)
  try {
    const old = openOldKeys(keys, mak, keystore.aadContext.userId)
    return findOldKey(old, version)?.mak
  } catch (error) {
    console.warn('The earlier vault keys do not open:', error)
    return undefined
  } finally {
    zeroize(mak)
  }
}

/** @returns null if there is none, or if the server keeps no history */
async function findLatest(api: HistoryApi): Promise<Target | null> {
  for (const { version } of (await api.fetchHistory()) ?? []) {
    try {
      return await openVersion(version, api)
    } catch (error) {
      // It may also have been removed since the list was made
      if (!isUnreadable(error) && !hasStatus(error, 404)) throw error
    }
  }
  return null
}

/**
 * Repair with the latest that is left: the version on the server or the open copy,
 * or both if neither has all changes of the other, as after a restored backup or an
 * earlier repair.
 */
async function repair(
  local: StoredManifestData | null,
  current: Current,
  api: HistoryApi
): Promise<SaveManifestResult> {
  const latest = await findLatest(api)
  const replaceWith = (manifest: ManifestV1, from: number) =>
    replaceUnreadable(manifest, from, current, api)

  if (!local) {
    if (!latest) throw new NothingToRestoreError()
    return replaceWith(latest.manifest, latest.version)
  }
  if (!latest) return replaceWith(local.manifest, local.serverVersion)

  const known = { version: local.serverVersion, etag: local.etag }
  if (await includesRevision(latest, known, api.fetchVersionEtag)) {
    return replaceWith(latest.manifest, latest.version)
  }
  // A server with a history has a record of every version since its first entry, so
  // without one the copy is from before a restored backup
  const isFromThisServer =
    local.etag !== null &&
    (await api.fetchVersionEtag?.(known.version)) === local.etag
  if (
    isFromThisServer &&
    (await includesRevision(
      { ...known, manifest: local.manifest },
      latest,
      api.fetchVersionEtag
    ))
  ) {
    return replaceWith(local.manifest, local.serverVersion)
  }

  const { threeWayMerge, undoRollback } =
    await import('@/lib/conflictResolution')
  const { merged } = threeWayMerge({
    base: local.manifest,
    local: local.manifest,
    remote: undoRollback(local.manifest, latest.manifest)
  })
  return replaceWith(merged, latest.version)
}

/**
 * Save what this device has, if the server does not have it: restoring an old
 * version must not be what loses it.
 * @returns What the server has afterwards
 */
async function keepLocal(
  local: StoredManifestData,
  target: Target,
  current: Current,
  api: HistoryApi
): Promise<Current> {
  const known = { version: local.serverVersion, etag: local.etag }

  const { manifest } = current
  if (manifest) {
    return (await includesRevision(
      { ...current, manifest },
      known,
      api.fetchVersionEtag
    ))
      ? current
      : saveManifest({ ...local, baseSnapshot: local.manifest }, api)
  }

  if (await includesRevision(target, known, api.fetchVersionEtag)) {
    return current
  }
  const history = (await api.fetchHistory()) ?? []
  if (history.some(({ etag }) => etag === local.etag)) return current
  return replaceUnreadable(local.manifest, local.serverVersion, current, api)
}

/**
 * Restore an earlier version, whatever state the server is in
 *
 * Based on what the server has now and not on what this page shows, which can be
 * older: the result is the earlier version, and not a mix with what other devices
 * saved since. What they save during the restore is merged.
 * @param version - 'latest' repairs a vault that does not open on the server, with
 *   the latest that does: a version of the server, the open copy, or both merged
 * @param local - The open vault, if any
 * @throws VaultChangedError, NothingToRestoreError, ManifestDecryptionError if the
 *   version does not open, or the error of the API: nothing was restored then.
 *   UnconfirmedSaveError: it may have been
 */
export async function restoreVersion(
  version: number | 'latest',
  local: StoredManifestData | null,
  api: HistoryApi
): Promise<SaveManifestResult> {
  let current = await fetchCurrent(api)

  if (version === 'latest') {
    if (current.manifest) throw new VaultChangedError()
    return repair(local, current, api)
  }

  const target = await openVersion(version, api)
  if (local) current = await keepLocal(local, target, current, api)
  if (!current.manifest) {
    return replaceUnreadable(target.manifest, target.version, current, api)
  }
  return saveManifest(
    {
      // Still true after going back, for devices that have not seen it yet
      manifest: { ...target.manifest, recovered: current.manifest.recovered },
      etag: current.etag,
      serverVersion: current.version,
      baseSnapshot: current.manifest
    },
    api
  )
}
