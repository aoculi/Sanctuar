import { randomBytes } from 'node:crypto'
import { decodeJwt, SignJWT } from 'jose'
import { nanoid } from 'nanoid'
import type { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import { config } from '../../src/config'
import { hashPassword } from '../../src/libs/crypto'
import { parseExpirationToMs } from '../../src/libs/jwt'

export type LoginResult = {
  user_id: string
  token: string
  expires_at: number
  created_at: number
  kdf: Record<string, unknown>
  wrapped_mk: string | null
}

export type RefreshResult = {
  token: string
  expires_at: number
  created_at: number
}

/**
 * An account from before login keys, which still logs in with its password. They
 * can no longer be made through the API.
 */
export async function addPasswordAccount(
  sqlite: Database,
  { login, password }: { login: string; password: string }
): Promise<string> {
  const userId = `u_${nanoid(21)}`
  const { memoryCost, timeCost, parallelism } = config.argon2.kdf
  sqlite.run(
    `INSERT INTO users (user_id, login, auth_scheme, auth_hash, kdf_algo,
       kdf_salt, kdf_m, kdf_t, kdf_p, hkdf_salt, created_at, updated_at)
     VALUES (?, ?, 1, ?, 'argon2id', ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      login,
      await hashPassword(password),
      randomBytes(32),
      memoryCost,
      timeCost,
      parallelism,
      randomBytes(16),
      Date.now(),
      Date.now()
    ]
  )
  return userId
}

/** Add an account from before login keys and login; returns login payload. */
export async function addAccountAndLogin(
  sqlite: Database,
  client: {
    auth: {
      login: { $post: (args: { json: unknown }) => Promise<Response> }
    }
  },
  credentials: { login: string; password: string }
): Promise<LoginResult> {
  await addPasswordAccount(sqlite, credentials)
  const loginRes = await client.auth.login.$post({ json: credentials })
  expect(loginRes.status).toBe(200)
  return (await loginRes.json()) as LoginResult
}

export function getJwtId(token: string): string {
  const jti = decodeJwt(token).jti
  if (!jti || typeof jti !== 'string') {
    throw new Error('Token missing jti claim')
  }
  return jti
}

/**
 * Build a signed JWT that is expired (access token exp in the past) but still
 * tied to the same jti — simulates reopening the extension after hours offline.
 */
export async function signExpiredAccessToken(
  userId: string,
  jwtId: string,
  expiredSecondsAgo = 3600
): Promise<string> {
  const secret = new TextEncoder().encode(config.jwt.secret)
  const now = Math.floor(Date.now() / 1000)

  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setJti(jwtId)
    .setIssuedAt(now - expiredSecondsAgo - 60)
    .setExpirationTime(now - expiredSecondsAgo)
    .sign(secret)
}

/** Set DB session expiry into the past (server session window ended). */
export function expireDbSession(sqlite: Database, jwtId: string): void {
  sqlite.run('UPDATE sessions SET expires_at = ? WHERE jwt_id = ?', [
    Date.now() - 1000,
    jwtId
  ])
}

export function getDbSessionExpiresAt(
  sqlite: Database,
  jwtId: string
): number | undefined {
  const row = sqlite
    .query<
      { expires_at: number },
      [string]
    >('SELECT expires_at FROM sessions WHERE jwt_id = ?')
    .get(jwtId)
  return row?.expires_at
}

export const ACCESS_TOKEN_TTL_MS = () =>
  parseExpirationToMs(config.jwt.expiresIn)

export const SESSION_TTL_MS = () =>
  parseExpirationToMs(config.jwt.sessionExpiresIn)
