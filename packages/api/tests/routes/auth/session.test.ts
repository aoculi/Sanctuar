// Sessions that have ended: protected-routes.test.ts
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { getSessionExpiry, setSessionExpiry } from '../../helpers/sessions'

const api = createTestApi()
beforeEach(api.reset)

describe('GET /auth/session', () => {
  const check = (token: string) =>
    api.request('GET', '/auth/session', { token })

  it('tells whose session it is, and when it ends on the server', async () => {
    const { userId, token } = await signUp(api)
    const inTenDays = Date.now() + 10 * 24 * 3_600_000
    setSessionExpiry(api.sqlite, token, inTenDays)
    const { status, body } = await check(token)
    expect(status).toBe(200)
    expect(body).toEqual({
      user_id: userId,
      valid: true,
      expires_at: inTenDays
    })
  })

  it('accepts every session of an account', async () => {
    const alice = await signUp(api)
    const second = await signIn(api, alice)
    expect(second).not.toBe(alice.token)
    for (const token of [alice.token, second]) {
      const { status, body } = await check(token)
      expect(status).toBe(200)
      expect(body).toMatchObject({
        user_id: alice.userId,
        expires_at: getSessionExpiry(api.sqlite, token)
      })
    }
  })
})
