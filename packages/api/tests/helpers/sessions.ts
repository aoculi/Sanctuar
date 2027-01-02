// Access tokens, and the sessions behind them in the database
import type { Database } from 'bun:sqlite'
import { decodeJwt, SignJWT } from 'jose'
import { config } from '../../src/config'
import { parseExpirationToMs } from '../../src/libs/jwt'

export const ACCESS_TOKEN_TTL = parseExpirationToMs(config.jwt.expiresIn)
export const SESSION_TTL = parseExpirationToMs(config.jwt.sessionExpiresIn)

export function getJwtId(token: string): string {
  const { jti } = decodeJwt(token)
  if (typeof jti !== 'string') throw new Error('Token missing jti claim')
  return jti
}

/** A token for the same session, as the server would sign it unless told otherwise */
export function signToken(
  userId: string,
  jwtId: string,
  { expiresIn = 3600, secret = config.jwt.secret } = {}
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setJti(jwtId)
    .setIssuedAt(now + Math.min(expiresIn, 0) - 60)
    .setExpirationTime(now + expiresIn)
    .sign(new TextEncoder().encode(secret))
}

/** What a device holds when it comes back after hours: its access token is over */
export const signExpiredAccessToken = (
  userId: string,
  jwtId: string,
  expiredSecondsAgo = 3600
) => signToken(userId, jwtId, { expiresIn: -expiredSecondsAgo })

/** When the session of a token ends on the server */
export const getSessionExpiry = (sqlite: Database, token: string) =>
  sqlite
    .query<
      { expires_at: number },
      [string]
    >('SELECT expires_at FROM sessions WHERE jwt_id = ?')
    .get(getJwtId(token))!.expires_at

export const setSessionExpiry = (sqlite: Database, token: string, at: number) =>
  sqlite.run('UPDATE sessions SET expires_at = ? WHERE jwt_id = ?', [
    at,
    getJwtId(token)
  ])
