// JWT utilities for session token generation and verification
import { SignJWT, jwtVerify } from 'jose'
import { config } from '../config'

/**
 * JWT payload structure
 */
interface JwtPayload {
  sub: string // user_id
  jti: string // JWT ID (unique session identifier)
  exp: number // Expiration timestamp (seconds)
  iat: number // Issued at timestamp (seconds)
}

/**
 * Generate a JWT token for a session
 * @param userId - User ID (sub claim)
 * @param jwtId - Unique JWT ID (jti claim)
 * @param expiresInMs - Token expiration in milliseconds (default: from config)
 * @returns Signed JWT token
 */
export async function generateToken(
  userId: string,
  jwtId: string,
  expiresInMs?: number
): Promise<string> {
  const secret = new TextEncoder().encode(config.jwt.secret)
  const now = Math.floor(Date.now() / 1000)

  // Parse expiration from config (e.g., "15m" -> 900 seconds)
  const expirationSeconds = expiresInMs
    ? Math.floor(expiresInMs / 1000)
    : parseExpirationTime(config.jwt.expiresIn)

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setJti(jwtId)
    .setIssuedAt(now)
    .setExpirationTime(now + expirationSeconds)
    .sign(secret)

  return token
}

/**
 * Verify and decode a JWT token
 * @param token - JWT token to verify
 * @returns Decoded payload if valid
 * @throws Error if token is invalid or expired
 */
export async function verifyToken(token: string): Promise<JwtPayload> {
  const secret = new TextEncoder().encode(config.jwt.secret)

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256']
    })

    return {
      sub: payload.sub!,
      jti: payload.jti!,
      exp: payload.exp!,
      iat: payload.iat!
    }
  } catch (error) {
    // Never log the token itself
    throw new Error('Invalid or expired token')
  }
}

/**
 * Parse expiration time string (e.g., "15m", "1h", "30s") to seconds
 * @param expiration - Expiration time string
 * @returns Expiration in seconds
 */
function parseExpirationTime(expiration: string): number {
  const match = expiration.match(/^(\d+)([smhd])$/)
  if (!match) {
    throw new Error(`Invalid expiration format: ${expiration}`)
  }

  const value = parseInt(match[1], 10)
  const unit = match[2]

  switch (unit) {
    case 's':
      return value
    case 'm':
      return value * 60
    case 'h':
      return value * 60 * 60
    case 'd':
      return value * 60 * 60 * 24
    default:
      throw new Error(`Invalid time unit: ${unit}`)
  }
}

/**
 * Parse expiration config to milliseconds
 */
export function parseExpirationToMs(expiration: string): number {
  return parseExpirationTime(expiration) * 1000
}

/** Access token (JWT) expiry — returned to the client as expires_at */
export function getAccessTokenExpirationTimestamp(): number {
  return Date.now() + parseExpirationToMs(config.jwt.expiresIn)
}

/** Server session expiry — stored in DB, gates refresh after long offline periods */
export function getSessionExpirationTimestamp(): number {
  return Date.now() + parseExpirationToMs(config.jwt.sessionExpiresIn)
}

/** Sessions created before this have to sign in again, however much they are used */
export function getOldestSessionStart(): number {
  return Date.now() - parseExpirationToMs(config.jwt.sessionMaxAge)
}

/**
 * @deprecated Use getAccessTokenExpirationTimestamp or getSessionExpirationTimestamp
 */
export function getExpirationTimestamp(expiresInMs?: number): number {
  if (expiresInMs !== undefined) {
    return Date.now() + expiresInMs
  }
  return getAccessTokenExpirationTimestamp()
}

/**
 * Verify only the signature, for refresh and logout. How long a session lasts is
 * decided by its row in the database, which also tells why it ended.
 */
export async function verifyTokenForRefresh(
  token: string
): Promise<JwtPayload> {
  const secret = new TextEncoder().encode(config.jwt.secret)

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      clockTolerance: Number.MAX_SAFE_INTEGER
    })

    return {
      sub: payload.sub!,
      jti: payload.jti!,
      exp: payload.exp!,
      iat: payload.iat!
    }
  } catch (error) {
    throw new Error('Invalid or expired token')
  }
}
