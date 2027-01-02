// Sessions that have ended already: protected-routes.test.ts
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { getJwtId, signExpiredAccessToken } from '../../helpers/sessions'

const api = createTestApi()
const logOut = (token: string) => api.request('POST', '/auth/logout', { token })

describe('POST /auth/logout', () => {
  let alice: Awaited<ReturnType<typeof signUp>>
  beforeEach(async () => {
    api.reset()
    alice = await signUp(api)
  })

  it('ends this session and no other', async () => {
    const other = await signIn(api, alice)
    const { status, body } = await logOut(alice.token)
    expect(status).toBe(200)
    expect(body).toEqual({ ok: true })

    const check = async (token: string) =>
      (await api.request('GET', '/auth/session', { token })).status
    expect(await check(alice.token)).toBe(401)
    expect(await check(other)).toBe(200)
    expect((await logOut(other)).status).toBe(200)
  })

  it('also ends it with an access token that has expired', async () => {
    const { userId, token } = alice
    const expired = await signExpiredAccessToken(userId, getJwtId(token))
    expect((await logOut(expired)).status).toBe(200)

    // Neither the expired token nor the original one can revive the session
    for (const old of [expired, token]) {
      const res = await api.request('POST', '/auth/refresh', { token: old })
      expect(res.status).toBe(401)
      expect(res.body.code).toBe('session_revoked')
    }
  })
})
