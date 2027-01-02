// Signing in with a password, as accounts from before login keys do. Login keys:
// login-key.test.ts
import { beforeEach, describe, expect, it } from 'bun:test'
import { decodeJwt } from 'jose'
import { config } from '../../../src/config'
import { addPasswordAccount } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { testUsers } from '../../helpers/fixtures'
import {
  ACCESS_TOKEN_TTL,
  getSessionExpiry,
  SESSION_TTL
} from '../../helpers/sessions'

const api = createTestApi()
const { alice } = testUsers
const login = (body: unknown = alice) =>
  api.request('POST', '/auth/login', { body })

describe('POST /auth/login', () => {
  let userId: string
  beforeEach(async () => {
    api.reset()
    userId = await addPasswordAccount(api, alice)
  })

  it('opens a session for the right password', async () => {
    const before = Date.now()
    const { status, body } = await login()
    expect(status).toBe(200)
    expect(body).toMatchObject({ user_id: userId, wrapped_mk: null })
    expect(body.created_at).toBeGreaterThanOrEqual(before)
    expect(body.created_at).toBeLessThanOrEqual(Date.now())

    const session = await api.request('GET', '/auth/session', {
      token: body.token
    })
    expect(session.status).toBe(200)
  })

  it.each([
    ['a wrong password', { ...alice, password: 'WrongPassword123!' }],
    ['an unknown login', { ...alice, login: 'nobody@example.com' }]
  ])('answers 401 to %s, without saying which it is', async (_name, body) => {
    const res = await login(body)
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'Invalid credentials' })
  })

  it.each([
    ['a password that is too short', { ...alice, password: 'short' }],
    ['a missing password', { login: alice.login }]
  ])('answers 400 to %s', async (_name, body) => {
    const res = await login(body)
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Invalid input')
    expect(Object.keys(res.body.details)).toEqual(['password'])
  })

  it('returns what the key of the vault is derived with', async () => {
    const { kdf } = (await login()).body
    const { kdf_salt } = api.sqlite
      .query<{ kdf_salt: Uint8Array }, []>('SELECT kdf_salt FROM users')
      .get()!
    expect(kdf).toMatchObject({
      algo: 'argon2id',
      salt: Buffer.from(kdf_salt).toString('base64'),
      m: config.argon2.kdf.memoryCost,
      t: config.argon2.kdf.timeCost,
      p: config.argon2.kdf.parallelism
    })
  })

  it('opens another session each time, for the same user', async () => {
    const [first, second] = [(await login()).body, (await login()).body]
    expect(first.token).not.toBe(second.token)
    expect(first.user_id).toBe(second.user_id)
  })

  it('tells when the access token expires, in an hour', async () => {
    const before = Date.now()
    const { expires_at, token } = (await login()).body
    expect(ACCESS_TOKEN_TTL).toBe(3_600_000)
    expect(expires_at).toBeGreaterThanOrEqual(before + ACCESS_TOKEN_TTL)
    expect(expires_at).toBeLessThanOrEqual(Date.now() + ACCESS_TOKEN_TTL)
    // The token itself only knows whole seconds
    expect(Math.abs(decodeJwt(token).exp! * 1000 - expires_at)).toBeLessThan(
      2000
    )
  })

  it('keeps the session for 30 days on the server', async () => {
    const before = Date.now()
    const expiry = getSessionExpiry(api.sqlite, (await login()).body.token)
    expect(SESSION_TTL).toBe(30 * 24 * 3_600_000)
    expect(expiry).toBeGreaterThanOrEqual(before + SESSION_TTL)
    expect(expiry).toBeLessThanOrEqual(Date.now() + SESSION_TTL)
  })
})
