// User repository - handles all database operations for users
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../database/db'
import {
  bookmarks,
  bookmarkTags,
  deletedAccounts,
  devicePins,
  manifestHistory,
  manifestLineage,
  manifests,
  type NewSession,
  type NewUser,
  sessions,
  tags,
  users,
  vaults
} from '../database/schema'
import { AUTH_SCHEME } from '../libs/login-key'
import type { Transaction } from './vault.repository'

/**
 * Find a user by login (email/username)
 * @param login - The login to search for
 * @returns User record or undefined if not found
 */
export async function findUserByLogin(login: string) {
  const result = await db
    .select()
    .from(users)
    .where(eq(users.login, login))
    .limit(1)

  return result[0]
}

/**
 * Find a user by user ID
 * @param userId - The user ID to search for
 * @returns User record or undefined if not found
 */
export async function findUserById(userId: string) {
  const result = await db
    .select()
    .from(users)
    .where(eq(users.userId, userId))
    .limit(1)

  return result[0]
}

/**
 * Check if a login already exists
 * @param login - The login to check
 * @returns True if login exists, false otherwise
 */
export async function loginExists(login: string): Promise<boolean> {
  const result = await db
    .select({ userId: users.userId })
    .from(users)
    .where(eq(users.login, login))
    .limit(1)

  return result.length > 0
}

/**
 * Create a new user
 * @param userData - User data to insert
 * @returns The created user record
 */
export async function createUser(userData: NewUser) {
  await db.insert(users).values(userData)

  // Fetch and return the created user
  return findUserById(userData.userId)
}

/**
 * Set the user's wrapped master key (WMK), only if none is stored yet.
 * Checked in the UPDATE itself so that two concurrent first uploads cannot
 * both succeed.
 * @param userId - The user ID to update
 * @param wmkData - WMK nonce and ciphertext
 * @returns True if the key was stored, false if the user already had one
 */
export async function setInitialUserWmk(
  userId: string,
  wmkData: {
    wmkNonce: Buffer
    wmkCiphertext: Buffer
    wmkLabel?: string
  }
): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({
      ...wmkData,
      updatedAt: Date.now()
    })
    .where(and(eq(users.userId, userId), isNull(users.wmkCiphertext)))
    .returning({ userId: users.userId })

  return updated.length > 0
}

/**
 * Replace the stored password hash, unless it changed in the meantime
 * @param userId - The user ID to update
 * @param currentHash - The hash that is expected to be stored
 * @param newHash - The hash to store instead
 * @returns True if the hash was replaced
 */
export async function replaceUserAuthHash(
  userId: string,
  currentHash: string,
  newHash: string
): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({ authHash: newHash, updatedAt: Date.now() })
    .where(and(eq(users.userId, userId), eq(users.authHash, currentHash)))
    .returning({ userId: users.userId })

  return updated.length > 0
}

/**
 * Switch an account from password to login key, unless its hash changed in the
 * meantime or it has no wrapped master key yet
 * @param userId - The user ID to update
 * @param currentHash - The password hash that is expected to be stored
 * @param loginKeyHash - Hash of the login key
 * @returns True if the account was switched
 */
export async function upgradeUserToLoginKey(
  userId: string,
  currentHash: string,
  loginKeyHash: string
): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({
      authScheme: AUTH_SCHEME.LOGIN_KEY,
      authHash: loginKeyHash,
      updatedAt: Date.now()
    })
    .where(
      and(
        eq(users.userId, userId),
        eq(users.authScheme, AUTH_SCHEME.PASSWORD),
        eq(users.authHash, currentHash),
        isNotNull(users.wmkCiphertext)
      )
    )
    .returning({ userId: users.userId })

  return updated.length > 0
}

/**
 * Store everything that depends on the password at once, end all sessions of
 * the user and open a new one. Either all of it happens or nothing does: a new
 * salt without the matching wrapped master key would make the vault unreadable.
 * @param userId - The user ID to update
 * @param currentHash - The login key hash that is expected to be stored
 * @param credentials - Values made from the new password
 * @param newSession - Session to open
 * @param alsoDo - More to do in the same transaction, for a new vault key. Must be
 *   synchronous. If it throws, nothing is changed.
 * @returns The updated user, or undefined if the stored hash had changed
 */
export function replaceUserCredentials(
  userId: string,
  currentHash: string,
  credentials: {
    authHash: string
    kdfSalt: Buffer
    wmkNonce: Buffer
    wmkCiphertext: Buffer
    keyId?: string
    oldKeys?: string
  },
  newSession: NewSession,
  alsoDo?: (tx: Transaction) => void
) {
  // Transactions are synchronous in bun:sqlite: nothing in here may be async
  return db.transaction(
    (tx) => {
      const now = Date.now()
      const user = tx
        .update(users)
        .set({ ...credentials, updatedAt: now })
        .where(
          and(
            eq(users.userId, userId),
            eq(users.authScheme, AUTH_SCHEME.LOGIN_KEY),
            eq(users.authHash, currentHash),
            isNotNull(users.wmkCiphertext)
          )
        )
        .returning()
        .get()
      if (!user) return undefined

      tx.update(sessions)
        .set({ revokedAt: now })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        .run()
      tx.insert(sessions).values(newSession).run()
      alsoDo?.(tx)
      return user
    },
    { behavior: 'immediate' }
  )
}

/**
 * Delete an account and everything stored for it. Either all of it happens or
 * nothing does.
 *
 * Every table is named here because SQLite does not enforce foreign keys unless
 * asked to (PRAGMA foreign_keys), and this API does not ask: no ON DELETE CASCADE
 * in the schema has any effect. A new table with user data must be added.
 * @param userId - The user ID to delete
 * @param currentHash - The login key hash that is expected to be stored
 * @returns False if the stored hash had changed: nothing was deleted
 */
export function deleteUserAccount(
  userId: string,
  currentHash: string
): boolean {
  // Transactions are synchronous in bun:sqlite: nothing in here may be async
  return db.transaction(
    (tx) => {
      const deleted = tx
        .delete(users)
        .where(and(eq(users.userId, userId), eq(users.authHash, currentHash)))
        .returning({ userId: users.userId })
        .get()
      if (!deleted) return false

      const vaultIds = tx
        .select({ vaultId: vaults.vaultId })
        .from(vaults)
        .where(eq(vaults.userId, userId))
      for (const table of [
        bookmarkTags,
        bookmarks,
        tags,
        manifestHistory,
        manifestLineage,
        manifests
      ]) {
        tx.delete(table).where(inArray(table.vaultId, vaultIds)).run()
      }
      tx.delete(vaults).where(eq(vaults.userId, userId)).run()
      tx.delete(sessions).where(eq(sessions.userId, userId)).run()
      tx.delete(devicePins).where(eq(devicePins.userId, userId)).run()

      tx.insert(deletedAccounts).values({ userId, deletedAt: Date.now() }).run()
      return true
    },
    { behavior: 'immediate' }
  )
}

/**
 * Whether an account existed and was deleted, as opposed to never seen
 * @param userId - The user ID of a token that this server signed
 */
export async function wasAccountDeleted(userId: string): Promise<boolean> {
  const result = await db
    .select({ userId: deletedAccounts.userId })
    .from(deletedAccounts)
    .where(eq(deletedAccounts.userId, userId))
    .limit(1)

  return result.length > 0
}
