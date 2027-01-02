/**
 * Manifest decryption utilities
 *
 * This module provides a clean, dedicated interface for decrypting
 * the vault manifest. It centralizes all manifest-related crypto logic.
 */

import { createApiError, type ApiError } from '@/lib/api'
import { constructAadManifest, STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  deriveKeyId,
  encryptAEAD,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { UnconfirmedSaveError } from '@/lib/errors'
import { includesRevision, type FetchVersionEtag } from '@/lib/lineage'
import { forgetSave, rememberSave } from '@/lib/pendingSave'
import { getStorageItem } from '@/lib/storage'
import { prepareForSave, readTrash } from '@/lib/trash'
import type { ManifestV1 } from '@/lib/types'
import type { KeystoreData } from '@/lib/unlock'

/**
 * Encrypted manifest response from API
 */
export type EncryptedManifest = {
  vault_id: string
  version: number
  etag: string
  nonce: string
  ciphertext: string
  size?: number
  updated_at: number
}

/**
 * Manifest decryption error types
 */
export class ManifestDecryptionError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message)
    this.name = 'ManifestDecryptionError'
  }
}

export class KeysNotAvailableError extends ManifestDecryptionError {
  constructor() {
    super('Keys not available for decryption. Vault may be locked.')
    this.name = 'KeysNotAvailableError'
  }
}

/**
 * Is this the vault itself that does not open, and not just a locked one? This
 * device has the right key, so someone else wrote it: see lib/vaultHistory.
 */
export function isUnreadable(error: unknown): boolean {
  return (
    error instanceof ManifestDecryptionError &&
    !(error instanceof KeysNotAvailableError)
  )
}

/** Another device, or someone with a stolen session, saved what nobody can open */
export class UnreadableVaultError extends Error {
  constructor() {
    super(
      'The vault on the server cannot be opened, so this change was not saved. ' +
        'Repair it first, with the button at the top.'
    )
    this.name = 'UnreadableVaultError'
  }
}

export class InvalidManifestError extends ManifestDecryptionError {
  constructor(cause?: unknown) {
    super('Failed to parse decrypted manifest data', cause)
    this.name = 'InvalidManifestError'
  }
}

/**
 * Creates an empty manifest with the given version
 */
export function createEmptyManifest(version: number): ManifestV1 {
  return {
    version,
    items: [],
    tags: [],
    collections: []
  }
}

/**
 * Validates and normalizes a parsed manifest object
 * Ensures required fields are present with valid defaults
 */
function normalizeManifest(data: unknown, version: number): ManifestV1 {
  if (!data || typeof data !== 'object') {
    return createEmptyManifest(version)
  }

  const manifest = data as Partial<ManifestV1>

  return {
    version: manifest.version ?? version,
    items: Array.isArray(manifest.items) ? manifest.items : [],
    tags: Array.isArray(manifest.tags) ? manifest.tags : [],
    collections: Array.isArray(manifest.collections)
      ? manifest.collections
      : [],
    trash: readTrash(manifest.trash, manifest.items ?? []),
    chain_head: manifest.chain_head,
    ...(Array.isArray(manifest.recovered)
      ? { recovered: manifest.recovered }
      : {})
  }
}

/**
 * Decrypts an encrypted manifest using the stored MAK key
 *
 * This is the main function to use for manifest decryption.
 * It handles all crypto initialization, key retrieval, and cleanup.
 *
 * @param encryptedManifest - The encrypted manifest from the API
 * @param oldMak - Key from before a password change (base64), for earlier versions
 * @returns The decrypted and parsed ManifestV1
 * @throws KeysNotAvailableError if the vault is locked
 * @throws ManifestDecryptionError if decryption fails
 */
export async function decryptManifest(
  encryptedManifest: EncryptedManifestPayload,
  oldMak?: string
): Promise<ManifestV1> {
  // Ensure crypto environment (libsodium) is initialized
  await whenCryptoReady()

  // Retrieve keys from storage
  const keystoreData = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)

  if (!keystoreData) {
    throw new KeysNotAvailableError()
  }

  const { mak: makBase64, aadContext } = keystoreData
  const mak = base64ToUint8Array(oldMak ?? makBase64)

  let plaintext: Uint8Array | undefined

  try {
    // Build AAD for manifest decryption
    const aad = new TextEncoder().encode(
      constructAadManifest(aadContext.userId, aadContext.vaultId)
    )

    // Decrypt the manifest
    plaintext = decryptAEAD(
      base64ToUint8Array(encryptedManifest.ciphertext),
      base64ToUint8Array(encryptedManifest.nonce),
      mak,
      aad
    )

    // Decode and parse
    const manifestText = new TextDecoder().decode(plaintext)
    const parsedData = JSON.parse(manifestText)

    return normalizeManifest(parsedData, encryptedManifest.version)
  } catch (error) {
    // If it's already our error type, rethrow
    if (error instanceof ManifestDecryptionError) {
      throw error
    }

    // Wrap other errors
    throw new ManifestDecryptionError('Failed to decrypt manifest', error)
  } finally {
    // Always zeroize sensitive data
    zeroize(mak)
    if (plaintext) {
      zeroize(plaintext)
    }
  }
}

/**
 * Encrypted manifest payload ready for API
 */
export type EncryptedManifestPayload = {
  version: number
  nonce: string
  ciphertext: string
  /** Names the key it is encrypted with, see deriveKeyId. Missing in older ones */
  key_id?: string
}

/**
 * Manifest encryption error types
 */
export class ManifestEncryptionError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message)
    this.name = 'ManifestEncryptionError'
  }
}

/**
 * Encrypts a manifest for storage on the server
 *
 * @param manifest - The manifest to encrypt
 * @param nextVersion - The version number for this manifest
 * @returns The encrypted manifest payload ready for API
 * @throws KeysNotAvailableError if the vault is locked
 * @throws ManifestEncryptionError if encryption fails
 */
export async function encryptManifest(
  manifest: ManifestV1,
  nextVersion: number
): Promise<EncryptedManifestPayload> {
  // Ensure crypto environment (libsodium) is initialized
  await whenCryptoReady()

  // Retrieve keys from storage
  const keystoreData = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)

  if (!keystoreData) {
    throw new KeysNotAvailableError()
  }

  const { mak: makBase64, aadContext } = keystoreData
  const mak = base64ToUint8Array(makBase64)

  try {
    // Build AAD for manifest encryption
    const aad = new TextEncoder().encode(
      constructAadManifest(aadContext.userId, aadContext.vaultId)
    )

    // Serialize and encrypt
    const plaintext = new TextEncoder().encode(JSON.stringify(manifest))
    const { nonce, ciphertext } = encryptAEAD(plaintext, mak, aad)

    return {
      version: nextVersion,
      nonce: uint8ArrayToBase64(nonce),
      ciphertext: uint8ArrayToBase64(ciphertext),
      key_id: deriveKeyId(mak)
    }
  } catch (error) {
    if (error instanceof ManifestDecryptionError) {
      throw error
    }
    throw new ManifestEncryptionError('Failed to encrypt manifest', error)
  } finally {
    zeroize(mak)
  }
}

async function getCurrentKeyId(): Promise<string | null> {
  const keystore = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)
  if (!keystore) return null
  const mak = base64ToUint8Array(keystore.mak)
  const keyId = deriveKeyId(mak)
  zeroize(mak)
  return keyId
}

/**
 * Input for saving a manifest
 */
export type SaveManifestInput = {
  manifest: ManifestV1
  etag: string | null
  serverVersion: number
  /** Base snapshot for 3-way merge on conflict (optional, enables conflict resolution) */
  baseSnapshot?: ManifestV1
}

/**
 * Response after saving a manifest
 */
export type SaveManifestResult = {
  vault_id: string
  version: number
  etag: string
  updated_at: number
  manifest: ManifestV1
  /** True if a conflict was resolved via 3-way merge */
  conflictResolved?: boolean
}

/**
 * API functions required for saving with conflict resolution
 */
export type SaveManifestApi = {
  save: (payload: {
    body: EncryptedManifestPayload
    headers?: Record<string, string>
  }) => Promise<{
    vault_id: string
    version: number
    etag: string
    updated_at: number
  }>
  /** Fetch latest manifest (for conflict resolution) */
  fetch: () => Promise<EncryptedManifest>
  /** To recognize a server that was restored from a backup */
  fetchVersionEtag?: FetchVersionEtag
}

/** The server refuses the manifest because it is over its size limit */
export class VaultFullError extends Error {
  readonly status = 413

  constructor() {
    super(
      'Your vault is full, so this change was not saved. ' +
        'Delete some bookmarks, then try again.'
    )
    this.name = 'VaultFullError'
  }
}

/** How many times to merge and retry when other devices keep saving first */
const MAX_MERGE_ATTEMPTS = 3

/**
 * Encrypts and saves a manifest to the server with automatic conflict resolution
 *
 * Large icons are replaced by small copies first, and the trash is cleaned up,
 * so the saved manifest can differ from the one given: use the one in the result.
 *
 * On 409 conflict:
 * 1. Fetches the latest server manifest
 * 2. Performs 3-way merge (base, local, remote)
 * 3. Retries save with merged result, up to MAX_MERGE_ATTEMPTS times
 *
 * If no answer comes, it finds out whether the server has it, and sends the same
 * again if not.
 *
 * If the server was restored from a backup since `baseSnapshot`, what it lost is
 * put back instead of being taken for deleted (see lib/lineage).
 *
 * @param input - The manifest data and version info
 * @param api - API functions for save and fetch
 * @returns The save result with updated etag and version
 * @throws UnconfirmedSaveError if it cannot be known whether this was saved
 * @throws UnreadableVaultError if there is nothing readable to merge with
 */
export async function saveManifest(
  input: SaveManifestInput,
  api: SaveManifestApi
): Promise<SaveManifestResult> {
  const doubt: Doubt = {}
  try {
    return await saveAndMerge(input, api, doubt)
  } catch (error) {
    const isKnown =
      !doubt.sent ||
      error instanceof UnreadableVaultError ||
      // Without a base, the caller looks at what the server has now
      (!input.baseSnapshot && hasStatus(error, 409))
    throw isKnown ? error : new UnconfirmedSaveError(doubt.sent)
  }
}

/** The last save that the server may have, although it did not confirm it */
type Doubt = { sent?: { version: number; nonce: string } }

/** @param doubt - Filled in as soon as there is one */
async function saveAndMerge(
  input: SaveManifestInput,
  api: SaveManifestApi,
  doubt: Doubt
): Promise<SaveManifestResult> {
  const { manifest, etag, serverVersion, baseSnapshot } = input

  const attemptSave = async (
    manifestToSave: ManifestV1,
    version: number,
    currentEtag: string | null
  ) => {
    const encrypted = await encryptManifest(manifestToSave, version + 1)

    const isFirstWrite = version === 0
    const headers: Record<string, string> = {}
    if (!isFirstWrite && currentEtag) {
      headers['If-Match'] = currentEtag
    }

    await rememberSave(encrypted)
    for (let isRetry = false; ; isRetry = true) {
      try {
        return assertSaved(await api.save({ body: encrypted, headers }))
      } catch (error) {
        if (!isOutcomeUnknown(error)) {
          await forgetSave(({ nonce }) => nonce === encrypted.nonce)
          if (hasStatus(error, 413)) throw new VaultFullError()
          // The password was changed in another page while this was being saved.
          // That is a new version of the vault too, so merge with it, using the
          // new key
          if (hasStatus(error, 403)) {
            const keyId = await getCurrentKeyId()
            if (keyId && keyId !== encrypted.key_id) {
              throw createApiError(409, 'The vault key changed')
            }
          }
          throw error
        }
        doubt.sent = { version: encrypted.version, nonce: encrypted.nonce }
      }

      // No answer, but the server can have it all the same
      const server = await api.fetch().catch((error) => {
        if (isFirstWrite && hasStatus(error, 404)) return null
        throw error
      })
      if (server?.nonce === encrypted.nonce) {
        const { vault_id, version, etag, updated_at } = server
        return { vault_id, version, etag, updated_at }
      }
      const isUnchanged = server
        ? server.version === version &&
          (currentEtag === null || server.etag === currentEtag)
        : isFirstWrite
      // As the server would say. This one may be part of what is there now:
      // merging it again adds nothing, as everything in it keeps its id.
      if (!isUnchanged) throw createApiError(409, 'Version conflict')
      if (isRetry) throw new UnconfirmedSaveError(doubt.sent)
    }
  }

  let conflict: unknown
  try {
    const compact = await prepareForSave(manifest)
    const response = await attemptSave(compact, serverVersion, etag)
    return { ...response, manifest: compact }
  } catch (error: unknown) {
    if (!hasStatus(error, 409) || !baseSnapshot) throw error
    conflict = error
  }

  const { threeWayMerge, undoRollback } =
    await import('@/lib/conflictResolution')

  let wasRolledBack = false

  for (let attempt = 0; attempt < MAX_MERGE_ATTEMPTS; attempt++) {
    // Fetch latest from server
    const serverData = await api.fetch()
    const remoteManifest = await decryptManifest(serverData).catch((error) => {
      throw isUnreadable(error) ? new UnreadableVaultError() : error
    })
    wasRolledBack ||= !(await includesRevision(
      { ...serverData, manifest: remoteManifest },
      { version: serverVersion, etag },
      api.fetchVersionEtag
    ))

    // The merge gets our icons as they were: shrinking them is not a change
    // the user made, and must not win over a new icon from another device
    const { merged } = threeWayMerge({
      base: baseSnapshot,
      local: manifest,
      remote: wasRolledBack
        ? undoRollback(baseSnapshot, remoteManifest)
        : remoteManifest
    })

    const compact = await prepareForSave(merged)

    try {
      const response = await attemptSave(
        compact,
        serverData.version,
        serverData.etag
      )
      return { ...response, manifest: compact, conflictResolved: true }
    } catch (error: unknown) {
      if (!hasStatus(error, 409)) throw error
      conflict = error
    }
  }

  throw conflict
}

/** Something between here and the server can answer in its place */
function assertSaved<T extends { version: number; etag: string }>(
  answer: T
): T {
  if (typeof answer?.version === 'number' && typeof answer.etag === 'string') {
    return answer
  }
  throw createApiError(-1, 'Unexpected answer', 'NETWORK_ERROR_FAILED')
}

/** Can the server have done what was asked, although this error came back? */
export function isOutcomeUnknown(error: unknown): boolean {
  const { status, details } = (error ?? {}) as Partial<ApiError>
  return (
    (status === -1 && details !== 'NETWORK_ERROR_CONFIGURE_API') ||
    // From a proxy in front of the server
    (!!status && [502, 503, 504].includes(status)) ||
    (!!status && status >= 520 && status < 530)
  )
}

/**
 * Check the HTTP status of an API error
 */
export function hasStatus(error: unknown, status: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === status
  )
}
