import { decodeJwt, SignJWT } from 'jose'
import type { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import { config } from '../../src/config'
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
 * Register (ignores 409 if already exists) and login; returns login payload.
 */
export async function registerAndLogin(
  client: {
    auth: {
      register: { $post: (args: { json: unknown }) => Promise<Response> }
      login: { $post: (args: { json: unknown }) => Promise<Response> }
    }
  },
  credentials: { login: string; password: string }
): Promise<LoginResult> {
  const registerRes = await client.auth.register.$post({ json: credentials })
  if (registerRes.status !== 201 && registerRes.status !== 409) {
    throw new Error(`Unexpected register status: ${registerRes.status}`)
  }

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
    .query<{ expires_at: number }, [string]>(
      'SELECT expires_at FROM sessions WHERE jwt_id = ?'
    )
    .get(jwtId)
  return row?.expires_at
}

export const ACCESS_TOKEN_TTL_MS = () =>
  parseExpirationToMs(config.jwt.expiresIn)

export const SESSION_TTL_MS = () =>
  parseExpirationToMs(config.jwt.sessionExpiresIn)
