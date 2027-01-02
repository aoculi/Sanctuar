// Vault service - handles vault business logic
import { nanoid } from 'nanoid'
import { config } from '../config'
import { computeEtag } from '../libs/etag'
import { createForbiddenError, ERROR_MESSAGES } from '../libs/errors'
import * as userRepository from '../repositories/user.repository'
import * as vaultRepository from '../repositories/vault.repository'

export interface VaultMetadataOutput {
  vault_id: string
  version: number
  bytes_total: number
  has_manifest: boolean
  updated_at: number
}

export interface ManifestOutput {
  vault_id: string
  version: number
  etag: string
  nonce: string
  ciphertext: string
  size: number
  updated_at: number
}

export interface HistoryEntryOutput {
  version: number
  etag: string
  size: number
  created_at: number
  replaced_at: number
}

export interface UpsertManifestInput {
  version: number
  nonce: string
  ciphertext: string
  size?: number
  /** Names the key it is encrypted with. Earlier extensions do not send it */
  key_id?: string
}

export interface UpsertManifestOutput {
  vault_id: string
  version: number
  etag: string
  updated_at: number
}

export const newVaultId = () => `vlt_${nanoid(21)}`

/**
 * Get vault metadata for a user
 * - Lazily creates vault if it doesn't exist
 * - Checks if manifest exists
 * - Returns vault metadata
 * @param userId - The user ID from the authenticated token
 * @returns Vault metadata
 */
export const getVaultMetadata = async (
  userId: string
): Promise<VaultMetadataOutput> => {
  try {
    // Try to find existing vault by user ID
    let vault = await vaultRepository.findVaultByUserId(userId)

    // If vault doesn't exist, create it lazily
    if (!vault) {
      const result = vaultRepository.findOrCreateVault(userId, newVaultId())
      vault = result.vault
      // Log vault creation (no sensitive data)
      if (result.created) console.log(`Vault created for user: ${userId}`)
    }

    // Check if manifest exists for this vault
    const hasManifest = await vaultRepository.manifestExists(vault.vaultId)

    // Return vault metadata
    return {
      vault_id: vault.vaultId,
      version: vault.version,
      bytes_total: vault.bytesTotal,
      has_manifest: hasManifest,
      updated_at: vault.updatedAt
    }
  } catch (error) {
    // Log error without sensitive data
    console.error(
      'Get vault metadata failed:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    throw new Error('Failed to retrieve vault metadata')
  }
}

/**
 * Get manifest for a user's vault
 * - Returns encrypted manifest blob
 * - Throws NotFoundError if manifest doesn't exist
 * @param userId - The user ID from the authenticated token
 * @returns Manifest data
 */
export const getManifest = async (userId: string): Promise<ManifestOutput> => {
  try {
    // Find vault by user ID
    const vault = await vaultRepository.findVaultByUserId(userId)

    if (!vault) {
      const error = new Error('Manifest not found')
      error.name = 'NotFoundError'
      throw error
    }

    // Get manifest by vault ID
    const manifest = await vaultRepository.getManifestByVaultId(vault.vaultId)

    if (!manifest) {
      const error = new Error('Manifest not found')
      error.name = 'NotFoundError'
      throw error
    }

    // Return manifest data (cast blobs to Buffer for TypeScript)
    const nonce = manifest.nonce as Buffer
    const ciphertext = manifest.ciphertext as Buffer

    return {
      vault_id: vault.vaultId,
      version: manifest.version,
      etag: manifest.etag,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      size: manifest.size,
      updated_at: manifest.updatedAt
    }
  } catch (error) {
    // Re-throw NotFoundError
    if (error instanceof Error && error.name === 'NotFoundError') {
      throw error
    }

    // Log error without sensitive data
    console.error(
      'Get manifest failed:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    throw new Error('Failed to retrieve manifest')
  }
}

/**
 * Decode a manifest, and return the checks to do against the one it replaces
 * @param ifMatch - ETag of the manifest that it was made from
 * @param keyId - Names the key it is encrypted with
 * @throws ValidationError, PayloadTooLargeError. The checks throw ConflictError, or
 *   ForbiddenError if it is encrypted with an outdated key
 */
export function prepareManifest(
  input: UpsertManifestInput,
  ifMatch: string | undefined,
  keyId: string | undefined
): vaultRepository.PrepareManifest {
  // Validate base64 format (must match base64 pattern)
  const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/

  if (!base64Regex.test(input.nonce) || !base64Regex.test(input.ciphertext)) {
    const error = new Error('Invalid base64 encoding')
    error.name = 'ValidationError'
    throw error
  }

  // Decode base64 nonce and ciphertext
  let nonceBuffer: Buffer
  let ciphertextBuffer: Buffer

  try {
    nonceBuffer = Buffer.from(input.nonce, 'base64')
    ciphertextBuffer = Buffer.from(input.ciphertext, 'base64')

    // Verify the decoded data can be re-encoded to the same string
    // This catches edge cases where Buffer.from accepts invalid base64
    if (
      nonceBuffer.toString('base64') !== input.nonce ||
      ciphertextBuffer.toString('base64') !== input.ciphertext
    ) {
      throw new Error('Invalid base64')
    }
  } catch (e) {
    const error = new Error('Invalid base64 encoding')
    error.name = 'ValidationError'
    throw error
  }

  // Calculate actual size
  const actualSize = ciphertextBuffer.length

  // Check max size
  if (actualSize > config.manifest.maxSize) {
    const error = new Error('Manifest exceeds maximum size')
    error.name = 'PayloadTooLargeError'
    throw error
  }

  return (current) => {
    // Encrypted with a key from before a password change: nobody could open it
    // with the current one. Before the checks below, which a client reacts to by
    // merging and trying again
    if (current.keyId !== null && keyId !== current.keyId) {
      throw createForbiddenError(ERROR_MESSAGES.VAULT_KEY_CHANGED)
    }

    // Validate version sequencing
    if (input.version !== current.version + 1) {
      const error = new Error('Version conflict: version must be current + 1')
      error.name = 'ConflictError'
      throw error
    }

    // Validate If-Match for updates (version > 1)
    if (input.version > 1) {
      if (!ifMatch) {
        const error = new Error('If-Match header required for updates')
        error.name = 'ConflictError'
        throw error
      }

      if (current.etag && ifMatch !== current.etag) {
        const error = new Error('ETag mismatch')
        error.name = 'ConflictError'
        throw error
      }
    }

    return {
      etag: computeEtag(
        current.vaultId,
        input.version,
        nonceBuffer,
        ciphertextBuffer
      ),
      version: input.version,
      nonce: nonceBuffer,
      ciphertext: ciphertextBuffer,
      size: actualSize,
      updatedAt: Date.now()
    }
  }
}

/**
 * Create or update manifest with optimistic concurrency control
 * - Validates version sequencing
 * - Validates ETag for updates (version > 1)
 * - Refuses an encrypted manifest that was saved before
 * - Computes new ETag
 * - Updates vault metadata, and keeps the replaced manifest in the history
 * @param userId - The user ID from the authenticated token
 * @param input - Manifest data
 * @param ifMatch - If-Match header value (ETag for concurrency control)
 * @returns Updated manifest metadata
 */
export const upsertManifest = async (
  userId: string,
  input: UpsertManifestInput,
  ifMatch?: string
): Promise<{ output: UpsertManifestOutput; isNew: boolean }> => {
  try {
    const prepare = prepareManifest(input, ifMatch, input.key_id)

    let isFirstWrite = false
    const { vaultId, manifest } = vaultRepository.saveManifest(
      userId,
      newVaultId(),
      (current) => {
        isFirstWrite = current.version === 0
        return prepare(current)
      }
    )

    console.log(
      `Manifest ${isFirstWrite ? 'created' : 'updated'} for vault: ${vaultId}, version: ${manifest.version}`
    )

    return {
      output: {
        vault_id: vaultId,
        version: manifest.version,
        etag: manifest.etag,
        updated_at: manifest.updatedAt
      },
      isNew: isFirstWrite
    }
  } catch (error) {
    // Re-throw known errors
    if (error instanceof Error) {
      if (
        [
          'ValidationError',
          'ConflictError',
          'PayloadTooLargeError',
          'ForbiddenError'
        ].includes(error.name)
      ) {
        throw error
      }
    }

    // Log error without sensitive data
    console.error(
      'Upsert manifest failed:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    throw new Error('Failed to save manifest')
  }
}

/**
 * List the earlier versions of a user's manifest, newest first
 * @param userId - The user ID from the authenticated token
 */
export const getHistory = async (
  userId: string
): Promise<HistoryEntryOutput[]> => {
  const versions = await vaultRepository.listHistory(userId)
  return versions.map((entry) => ({
    version: entry.version,
    etag: entry.etag,
    size: entry.size,
    created_at: entry.createdAt,
    replaced_at: entry.replacedAt
  }))
}

/**
 * Get one earlier version, in the format of getManifest()
 * @param userId - The user ID from the authenticated token
 * @returns undefined if it is not in the history
 */
export const getHistoryVersion = async (
  userId: string,
  version: number
): Promise<ManifestOutput | undefined> => {
  const entry = await vaultRepository.getHistoryVersion(userId, version)
  return (
    entry && {
      vault_id: entry.vaultId,
      version: entry.version,
      etag: entry.etag,
      nonce: entry.nonce.toString('base64'),
      ciphertext: entry.ciphertext.toString('base64'),
      size: entry.size,
      updated_at: entry.createdAt
    }
  )
}

/**
 * Get the ETag that a version has or had on this server
 * @returns null if there is no record of that version
 */
export const getVersionEtag = async (
  userId: string,
  version: number
): Promise<string | null> =>
  (await vaultRepository.getVersionEtag(userId, version)) ?? null

/** What opens versions from before the vault key changed, see POST /auth/rekey */
export const getVaultKeys = async (
  userId: string
): Promise<{ key_id: string | null; old_keys: string | null }> => {
  const user = await userRepository.findUserById(userId)
  return { key_id: user?.keyId ?? null, old_keys: user?.oldKeys ?? null }
}
