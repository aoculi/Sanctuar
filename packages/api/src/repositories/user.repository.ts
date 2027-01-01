// User repository - handles all database operations for users
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../database/db'
import { NewUser, users } from '../database/schema'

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
 */
export async function replaceUserAuthHash(
  userId: string,
  currentHash: string,
  newHash: string
): Promise<void> {
  await db
    .update(users)
    .set({ authHash: newHash, updatedAt: Date.now() })
    .where(and(eq(users.userId, userId), eq(users.authHash, currentHash)))
}
