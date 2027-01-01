import { describe, expect, it } from 'bun:test'
import { SignJWT } from 'jose'
import { config } from '../../src/config'
import {
  generateToken,
  getAccessTokenExpirationTimestamp,
  getSessionExpirationTimestamp,
  parseExpirationToMs,
  verifyToken,
  verifyTokenForRefresh
} from '../../src/libs/jwt'

describe('jwt utilities', () => {
  const userId = 'u_test_jwt_user'
  const jwtId = 'jti_test_jwt_session'

  it('parseExpirationToMs parses hour and day units', () => {
    expect(parseExpirationToMs('1h')).toBe(60 * 60 * 1000)
    expect(parseExpirationToMs('30d')).toBe(30 * 24 * 60 * 60 * 1000)
  })

  it('access token expiry is shorter than server session expiry', () => {
    const access = getAccessTokenExpirationTimestamp()
    const session = getSessionExpirationTimestamp()
    const now = Date.now()

    expect(access - now).toBeLessThanOrEqual(
      parseExpirationToMs(config.jwt.expiresIn) + 1000
    )
    expect(session - now).toBeGreaterThan(access - now)
    expect(session - now).toBeGreaterThanOrEqual(
      parseExpirationToMs(config.jwt.sessionExpiresIn) - 1000
    )
  })

  it('verifyToken rejects an expired access token', async () => {
    const secret = new TextEncoder().encode(config.jwt.secret)
    const now = Math.floor(Date.now() / 1000)
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setJti(jwtId)
      .setIssuedAt(now - 7200)
      .setExpirationTime(now - 3600)
      .sign(secret)

    await expect(verifyToken(expired)).rejects.toThrow(
      'Invalid or expired token'
    )
  })

  it('verifyTokenForRefresh accepts the same expired access token', async () => {
    const secret = new TextEncoder().encode(config.jwt.secret)
    const now = Math.floor(Date.now() / 1000)
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setJti(jwtId)
      .setIssuedAt(now - 7200)
      .setExpirationTime(now - 3600)
      .sign(secret)

    const payload = await verifyTokenForRefresh(expired)
    expect(payload.sub).toBe(userId)
    expect(payload.jti).toBe(jwtId)
  })

  it('verifyTokenForRefresh rejects tokens with invalid signature', async () => {
    const token = await generateToken(userId, jwtId)
    const tampered = token.slice(0, -4) + 'xxxx'

    await expect(verifyTokenForRefresh(tampered)).rejects.toThrow(
      'Invalid or expired token'
    )
  })

  it('generateToken produces a verifiable non-expired token', async () => {
    const token = await generateToken(userId, jwtId)
    const payload = await verifyToken(token)
    expect(payload.sub).toBe(userId)
    expect(payload.jti).toBe(jwtId)
  })
})
