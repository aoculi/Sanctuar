// Session repository - handles all database operations for sessions
import { and, desc, eq, gte, isNull, lt, ne, sql } from 'drizzle-orm'
import { db } from '../database/db'
import {
  type NewSession,
  type SessionRow,
  sessions,
  users
} from '../database/schema'
import { getOldestSessionStart } from '../libs/jwt'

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

/** Sessions that can still be used: neither ended, nor expired, nor too old */
const isActive = () =>
  and(
    isNull(sessions.revokedAt),
    gte(sessions.expiresAt, Date.now()),
    gte(sessions.createdAt, getOldestSessionStart())
  )

/**
 * List the active sessions of a user, last used first
 * @param userId - The user ID
 */
export async function findActiveSessionsByUserId(userId: string) {
  return db
    .select({
      sessionId: sessions.sessionId,
      jwtId: sessions.jwtId,
      browser: sessions.browser,
      os: sessions.os,
      createdAt: sessions.createdAt,
      lastUsedAt: sessions.lastUsedAt
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isActive()))
    .orderBy(desc(sql`coalesce(${sessions.lastUsedAt}, ${sessions.createdAt})`))
}

/**
 * Revoke other sessions of a user, if the credentials checked for it are still the
 * stored ones and the session that asks has not ended meanwhile: a stolen session
 * that the owner has just ended must not end theirs.
 * @param userId - The user ID: sessions of others are never touched
 * @param authHash - The user's auth_hash that the login key was checked against
 * @param currentJwtId - JWT ID of the session that asks, which stays
 * @param sessionId - The only session to revoke. All others if undefined
 * @returns How many sessions were revoked, or undefined if nothing was allowed
 */
export function revokeOtherSessions(
  userId: string,
  authHash: string,
  currentJwtId: string,
  sessionId?: string
): number | undefined {
  // Transactions are synchronous in bun:sqlite: nothing in here may be async
  return db.transaction(
    (tx) => {
      const allowed = tx
        .select({ userId: users.userId })
        .from(users)
        .innerJoin(sessions, eq(sessions.userId, users.userId))
        .where(
          and(
            eq(users.userId, userId),
            eq(users.authHash, authHash),
            eq(sessions.jwtId, currentJwtId),
            isActive()
          )
        )
        .get()
      if (!allowed) return undefined

      return tx
        .update(sessions)
        .set({ revokedAt: Date.now() })
        .where(
          and(
            eq(sessions.userId, userId),
            ne(sessions.jwtId, currentJwtId),
            sessionId === undefined
              ? undefined
              : eq(sessions.sessionId, sessionId),
            isActive()
          )
        )
        .returning({ sessionId: sessions.sessionId })
        .all().length
    },
    { behavior: 'immediate' }
  )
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
export async function deleteExpiredSessions(
  beforeTimestamp: number
): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(lt(sessions.expiresAt, beforeTimestamp))
    .returning({ sessionId: sessions.sessionId })
  return deleted.length
}

/**
 * Extend a session when it is refreshed
 * @param jwtId - The JWT ID to update
 * @param refreshed - New expiration, and what the list of sessions shows
 */
export async function updateRefreshedSession(
  jwtId: string,
  refreshed: Pick<SessionRow, 'expiresAt' | 'lastUsedAt' | 'browser' | 'os'>
): Promise<void> {
  await db.update(sessions).set(refreshed).where(eq(sessions.jwtId, jwtId))
}
