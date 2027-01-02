// Vault repository - handles all database operations for vaults
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../database/db'
import {
  manifestHistory,
  manifestLineage,
  type ManifestRow,
  manifests,
  users,
  type VaultRow,
  vaults
} from '../database/schema'
import { computeFingerprint } from '../libs/etag'
import { findExpiredVersions } from '../libs/history-retention'

/**
 * Find a vault by user ID
 * @param userId - The user ID to search for
 * @returns Vault record or undefined if not found
 */
export async function findVaultByUserId(userId: string) {
  const result = await db
    .select()
    .from(vaults)
    .where(eq(vaults.userId, userId))
    .limit(1)

  return result[0]
}

/**
 * Check if a manifest exists for a vault
 * @param vaultId - The vault ID to check
 * @returns True if manifest exists, false otherwise
 */
export async function manifestExists(vaultId: string): Promise<boolean> {
  const result = await db
    .select({ vaultId: manifests.vaultId })
    .from(manifests)
    .where(eq(manifests.vaultId, vaultId))
    .limit(1)

  return result.length > 0
}

/**
 * Get manifest by vault ID
 * @param vaultId - The vault ID to search for
 * @returns Manifest record or undefined if not found
 */
export async function getManifestByVaultId(vaultId: string) {
  const result = await db
    .select()
    .from(manifests)
    .where(eq(manifests.vaultId, vaultId))
    .limit(1)

  return result[0]
}

/**
 * Find a user's vault, creating it on first use
 *
 * Runs in one immediate transaction: `vaults.user_id` has no unique
 * constraint, so this is what guarantees a single vault per user.
 * @throws Error if the account was deleted since the request was authenticated
 * @param userId - The user ID the vault belongs to
 * @param newVaultId - ID to give the vault if it has to be created
 */
export function findOrCreateVault(userId: string, newVaultId: string) {
  return db.transaction((tx) => findOrCreateVaultIn(tx, userId, newVaultId), {
    behavior: 'immediate'
  })
}

// Transactions are synchronous in bun:sqlite. An async callback would commit
// at its first await, so nothing in here may be async.
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Write to a vault, unless it was deleted with its account since the request was
 * authenticated
 * @param write - Must be synchronous
 * @throws NotFoundError if the vault no longer exists: nothing is written
 */
export function writeToVault(
  vaultId: string,
  write: (tx: Transaction) => void
): void {
  db.transaction(
    (tx) => {
      const vault = tx
        .select({ vaultId: vaults.vaultId })
        .from(vaults)
        .where(eq(vaults.vaultId, vaultId))
        .get()
      if (!vault) {
        const error = new Error('Vault not found')
        error.name = 'NotFoundError'
        throw error
      }
      write(tx)
    },
    { behavior: 'immediate' }
  )
}

function findOrCreateVaultIn(
  tx: Transaction,
  userId: string,
  newVaultId: string
): { vault: VaultRow; created: boolean } {
  const existing = tx
    .select()
    .from(vaults)
    .where(eq(vaults.userId, userId))
    .limit(1)
    .get()
  if (existing) return { vault: existing, created: false }

  const user = tx
    .select({ userId: users.userId })
    .from(users)
    .where(eq(users.userId, userId))
    .get()
  if (!user) throw new Error('The account no longer exists')

  const vault = tx
    .insert(vaults)
    .values({
      vaultId: newVaultId,
      userId,
      version: 0,
      bytesTotal: 0,
      updatedAt: Date.now()
    })
    .returning()
    .get()
  return { vault, created: true }
}

/**
 * Keep the manifest that is about to be replaced, and delete the older ones that
 * are no longer needed
 */
function addToHistory(tx: Transaction, replaced: ManifestRow, now: number) {
  const { vaultId, version, etag, size } = replaced
  const nonce = replaced.nonce as Buffer
  const ciphertext = replaced.ciphertext as Buffer
  const content = {
    etag,
    size,
    createdAt: replaced.updatedAt,
    replacedAt: now,
    nonce,
    ciphertext
  }
  const record = { etag, fingerprint: computeFingerprint(nonce, ciphertext) }

  // A version can only be there already if someone edited the database by hand.
  // That must not block every save from then on.
  tx.insert(manifestHistory)
    .values({ vaultId, version, ...content })
    .onConflictDoUpdate({
      target: [manifestHistory.vaultId, manifestHistory.version],
      set: content
    })
    .run()
  tx.insert(manifestLineage)
    .values({ vaultId, version, ...record })
    .onConflictDoUpdate({
      target: [manifestLineage.vaultId, manifestLineage.version],
      set: record
    })
    .run()

  const versions = tx
    .select({
      version: manifestHistory.version,
      createdAt: manifestHistory.createdAt,
      replacedAt: manifestHistory.replacedAt
    })
    .from(manifestHistory)
    .where(eq(manifestHistory.vaultId, vaultId))
    .all()
  const expired = findExpiredVersions(versions, now)
  if (expired.length > 0) {
    tx.delete(manifestHistory)
      .where(
        and(
          eq(manifestHistory.vaultId, vaultId),
          inArray(manifestHistory.version, expired)
        )
      )
      .run()
  }
}

/** Was this exact encrypted manifest saved before, or is it the current one? */
function wasSavedBefore(
  tx: Transaction,
  vaultId: string,
  manifest: Pick<ManifestRow, 'nonce' | 'ciphertext'>,
  current: ManifestRow
): boolean {
  const nonce = manifest.nonce as Buffer
  const ciphertext = manifest.ciphertext as Buffer
  if (
    nonce.equals(current.nonce as Buffer) &&
    ciphertext.equals(current.ciphertext as Buffer)
  ) {
    return true
  }
  const earlier = tx
    .select({ version: manifestLineage.version })
    .from(manifestLineage)
    .where(
      and(
        eq(manifestLineage.vaultId, vaultId),
        eq(manifestLineage.fingerprint, computeFingerprint(nonce, ciphertext))
      )
    )
    .limit(1)
    .get()
  return earlier !== undefined
}

/**
 * Save a manifest, if `prepare` accepts the current one
 *
 * Reading the current version, checking it, and writing the manifest and vault
 * rows all happen in one immediate transaction: either all rows change or none
 * does, and no other save can slip in between. The manifest that is replaced goes
 * to the history in the same transaction.
 * @param userId - The user ID the vault belongs to
 * @param newVaultId - ID to give the vault if it has to be created
 * @param prepare - Checks the current state (throws to refuse the save) and
 *   returns the manifest to store. Must be synchronous.
 * @throws ValidationError if this encrypted manifest was saved before. Devices use
 *   a new random nonce for each save, also to restore an old version, so only
 *   someone who cannot encrypt would send one again: a stolen session could take
 *   the vault back in time without any device noticing.
 */
export function saveManifest(
  userId: string,
  newVaultId: string,
  prepare: PrepareManifest
) {
  return db.transaction(
    (tx) => saveManifestIn(tx, userId, newVaultId, prepare),
    { behavior: 'immediate' }
  )
}

export type PrepareManifest = (current: {
  vaultId: string
  version: number
  etag: string | undefined
  /** Names the vault key, see users.key_id */
  keyId: string | null
}) => Omit<ManifestRow, 'vaultId'>

/** saveManifest() as part of a larger transaction */
export function saveManifestIn(
  tx: Transaction,
  userId: string,
  newVaultId: string,
  prepare: PrepareManifest
) {
  const { vault } = findOrCreateVaultIn(tx, userId, newVaultId)
  const { vaultId } = vault
  const user = tx
    .select({ keyId: users.keyId })
    .from(users)
    .where(eq(users.userId, userId))
    .get()
  const stored = tx
    .select()
    .from(manifests)
    .where(eq(manifests.vaultId, vaultId))
    .get()

  // The manifest's own version is the one clients see. The vault row can be
  // behind if a save was interrupted before both were written together.
  const manifest = prepare({
    vaultId,
    version: stored?.version ?? vault.version,
    etag: stored?.etag,
    keyId: user?.keyId ?? null
  })

  if (stored) {
    if (wasSavedBefore(tx, vaultId, manifest, stored)) {
      const error = new Error('This manifest was already saved before')
      error.name = 'ValidationError'
      throw error
    }
    addToHistory(tx, stored, manifest.updatedAt)
  }

  tx.insert(manifests)
    .values({ vaultId, ...manifest })
    .onConflictDoUpdate({ target: manifests.vaultId, set: manifest })
    .run()
  tx.update(vaults)
    .set({
      version: manifest.version,
      bytesTotal: manifest.size,
      updatedAt: manifest.updatedAt
    })
    .where(eq(vaults.vaultId, vaultId))
    .run()

  return { vaultId, manifest }
}

/**
 * List the earlier versions of a user's manifest, without their content
 * @returns Newest first
 */
export async function listHistory(userId: string) {
  return db
    .select({
      version: manifestHistory.version,
      etag: manifestHistory.etag,
      size: manifestHistory.size,
      createdAt: manifestHistory.createdAt,
      replacedAt: manifestHistory.replacedAt
    })
    .from(manifestHistory)
    .innerJoin(vaults, eq(vaults.vaultId, manifestHistory.vaultId))
    .where(eq(vaults.userId, userId))
    .orderBy(desc(manifestHistory.version))
}

/**
 * Get one earlier version of a user's manifest
 */
export async function getHistoryVersion(userId: string, version: number) {
  const result = await db
    .select({ manifest: manifestHistory })
    .from(manifestHistory)
    .innerJoin(vaults, eq(vaults.vaultId, manifestHistory.vaultId))
    .where(and(eq(vaults.userId, userId), eq(manifestHistory.version, version)))
    .limit(1)

  return result[0]?.manifest
}

/**
 * Get the ETag that a version of a user's manifest has or had on this server
 * @returns undefined if there is no record of that version
 */
export async function getVersionEtag(
  userId: string,
  version: number
): Promise<string | undefined> {
  for (const table of [manifests, manifestLineage]) {
    const result = await db
      .select({ etag: table.etag })
      .from(table)
      .innerJoin(vaults, eq(vaults.vaultId, table.vaultId))
      .where(and(eq(vaults.userId, userId), eq(table.version, version)))
      .limit(1)
    if (result[0]) return result[0].etag
  }
  return undefined
}
