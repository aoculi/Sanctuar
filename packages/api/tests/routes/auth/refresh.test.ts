// Sessions that have ended: protected-routes.test.ts
import { beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import {
  ACCESS_TOKEN_TTL,
  getJwtId,
  getSessionExpiry,
  SESSION_TTL,
  setSessionExpiry,
  signExpiredAccessToken
} from '../../helpers/sessions'

const api = createTestApi()
const refresh = (token: string) =>
  api.request('POST', '/auth/refresh', { token })
const checkSession = async (token: string) =>
  (await api.request('GET', '/auth/session', { token })).status

describe('POST /auth/refresh', () => {
  let userId: string
  let token: string
  beforeEach(async () => {
    api.reset()
    ;({ userId, token } = await signUp(api))
  })

  it('returns a new access token that is valid for an hour from now', async () => {
    const later = Date.now() + 30 * 60_000
    setSystemTime(new Date(later))
    const { status, body } = await refresh(token)
    expect(status).toBe(200)
    expect(body.created_at - later).toBeWithin(0, 1000)
    expect(body.expires_at - later - ACCESS_TOKEN_TTL).toBeWithin(0, 1000)

    // The first one is over by then
    setSystemTime(new Date(later + 45 * 60_000))
    expect(await checkSession(body.token)).toBe(200)
  })

  it('accepts an access token that has expired, as long as the session lasts', async () => {
    const expired = await signExpiredAccessToken(userId, getJwtId(token))
    const { status, body } = await refresh(expired)
    expect(status).toBe(200)
    expect(await checkSession(body.token)).toBe(200)
  })

  it('keeps the session for another 30 days', async () => {
    const before = Date.now()
    setSessionExpiry(api.sqlite, token, before + 60_000)
    await refresh(token)
    const expiry = getSessionExpiry(api.sqlite, token)
    expect(expiry).toBeGreaterThanOrEqual(before + SESSION_TTL)
    expect(expiry).toBeLessThanOrEqual(Date.now() + SESSION_TTL)
  })

  it('does not revive a session that has expired', async () => {
    setSessionExpiry(api.sqlite, token, Date.now() - 1000)
    const expired = await signExpiredAccessToken(userId, getJwtId(token))
    const { status, body } = await refresh(expired)
    expect(status).toBe(401)
    expect(body.code).toBe('session_expired')
  })

  it('stays in the same session', async () => {
    const { body } = await refresh(token)
    expect(getJwtId(body.token)).toBe(getJwtId(token))
  })
})
