import { describe, expect, it } from 'bun:test'
import { config } from '../../src/config'
import {
  generateToken,
  getAccessTokenExpirationTimestamp,
  getSessionExpirationTimestamp,
  parseExpirationToMs,
  verifyToken,
  verifyTokenForRefresh
} from '../../src/libs/jwt'
import { signExpiredAccessToken, signToken } from '../helpers/sessions'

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

  it('accepts an expired access token for a refresh only', async () => {
    const expired = await signExpiredAccessToken(userId, jwtId)
    await expect(verifyToken(expired)).rejects.toThrow(
      'Invalid or expired token'
    )
    expect(await verifyTokenForRefresh(expired)).toMatchObject({
      sub: userId,
      jti: jwtId
    })
  })

  it.each([
    ['verifyToken', verifyToken],
    ['verifyTokenForRefresh', verifyTokenForRefresh]
  ])(
    '%s rejects a token that was signed with another secret',
    async (_name, verify) => {
      const forged = await signToken(userId, jwtId, { secret: 'x'.repeat(64) })
      await expect(verify(forged)).rejects.toThrow('Invalid or expired token')
      expect(await verify(await signToken(userId, jwtId))).toMatchObject({
        jti: jwtId
      })
    }
  )

  it('generateToken produces a verifiable non-expired token', async () => {
    const token = await generateToken(userId, jwtId)
    const payload = await verifyToken(token)
    expect(payload.sub).toBe(userId)
    expect(payload.jti).toBe(jwtId)
  })
})
