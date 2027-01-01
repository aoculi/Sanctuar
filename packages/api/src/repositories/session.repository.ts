// Session repository - handles all database operations for sessions
import { and, eq, lt } from 'drizzle-orm'
import { db } from '../database/db'
import { NewSession, sessions, users } from '../database/schema'

/**
 * Find a session by JWT ID (jti)
 * @param jwtId - The JWT ID to search for
 * @returns Session record or undefined if not found
 */
export async function findSessionByJwtId(jwtId: string) {
  const result = await db
    .select()
    .from(sessions)
    .where(eq(sessions.jwtId, jwtId))
    .limit(1)

  return result[0]
}

/**
 * Create a new session, if the credentials checked for it are still the stored
 * ones. Checking a password takes a while: if it is changed during that time,
 * the old one must not open a session that the change has just ended.
 * @param sessionData - Session data to insert
 * @param authHash - The user's auth_hash that the login was checked against
 * @returns True if the session was created
 */
export function createSession(
  sessionData: NewSession,
  authHash: string
): boolean {
  // Transactions are synchronous in bun:sqlite: nothing in here may be async
  return db.transaction(
    (tx) => {
      const user = tx
        .select({ userId: users.userId })
        .from(users)
        .where(
          and(
            eq(users.userId, sessionData.userId),
            eq(users.authHash, authHash)
          )
        )
        .get()
      if (!user) return false

      tx.insert(sessions).values(sessionData).run()
      return true
    },
    { behavior: 'immediate' }
  )
}

/**
 * Revoke a session by session ID
 * @param sessionId - The session ID to revoke
 */
async function revokeSession(sessionId: string): Promise<void> {
  const now = Date.now()

  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(eq(sessions.sessionId, sessionId))
}

/**
 * Revoke a session by JWT ID
 * @param jwtId - The JWT ID to revoke
 */
export async function revokeSessionByJwtId(jwtId: string): Promise<void> {
  const now = Date.now()

  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(eq(sessions.jwtId, jwtId))
}

/**
 * Delete expired sessions (cleanup)
 * @param beforeTimestamp - Delete sessions expired before this timestamp
 * @returns Number of deleted sessions
 */
async function deleteExpiredSessions(beforeTimestamp: number): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, beforeTimestamp))
}

/**
 * Get all sessions for a user
 * @param userId - The user ID
 * @returns Array of session records
 */
async function findSessionsByUserId(userId: string) {
  return db.select().from(sessions).where(eq(sessions.userId, userId))
}

/**
 * Update session expiration time
 * @param jwtId - The JWT ID to update
 * @param expiresAt - New expiration timestamp
 */
export async function updateSessionExpiration(
  jwtId: string,
  expiresAt: number
): Promise<void> {
  await db.update(sessions).set({ expiresAt }).where(eq(sessions.jwtId, jwtId))
}
