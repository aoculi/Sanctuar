// Vault repository - handles all database operations for vaults
import { eq } from 'drizzle-orm'
import { db } from '../database/db'
import {
  type ManifestRow,
  manifests,
  users,
  type VaultRow,
  vaults
} from '../database/schema'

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
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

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
 * Save a manifest, if `prepare` accepts the current one
 *
 * Reading the current version, checking it, and writing the manifest and vault
 * rows all happen in one immediate transaction: either both rows change or
 * none does, and no other save can slip in between.
 * @param userId - The user ID the vault belongs to
 * @param newVaultId - ID to give the vault if it has to be created
 * @param prepare - Checks the current state (throws to refuse the save) and
 *   returns the manifest to store. Must be synchronous.
 */
export function saveManifest(
  userId: string,
  newVaultId: string,
  prepare: (current: {
    vaultId: string
    version: number
    etag: string | undefined
  }) => Omit<ManifestRow, 'vaultId'>
) {
  return db.transaction(
    (tx) => {
      const { vault } = findOrCreateVaultIn(tx, userId, newVaultId)
      const { vaultId } = vault
      const stored = tx
        .select({ version: manifests.version, etag: manifests.etag })
        .from(manifests)
        .where(eq(manifests.vaultId, vaultId))
        .get()

      // The manifest's own version is the one clients see. The vault row can be
      // behind if a save was interrupted before both were written together.
      const manifest = prepare({
        vaultId,
        version: stored?.version ?? vault.version,
        etag: stored?.etag
      })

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
    },
    { behavior: 'immediate' }
  )
}
