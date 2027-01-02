import { beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { config } from '../../../src/config'
import * as sessionRepository from '../../../src/repositories/session.repository'
import { createTestApi } from '../../helpers/api'
import { catchErrors } from '../../helpers/console'
import { newAccount } from '../../helpers/login-key-client'

const api = createTestApi()
const login = 'alice@example.com'

// Keys and salts that are malformed: login-key.test.ts
describe('POST /auth/register', () => {
  const register = (body: unknown) =>
    api.request('POST', '/auth/register', { body })
  const logIn = ({ login, auth_key }: ReturnType<typeof newAccount>) =>
    api.request('POST', '/auth/login', { body: { login, auth_key } })

  beforeEach(api.reset)

  it('registers a new user with the salts of the client', async () => {
    const account = newAccount(login)
    const res = await register(account)

    expect(res.status).toBe(201)
    const data = res.body
    expect(data.user_id).toMatch(/^u_/)
    expect(data.auth_scheme).toBe(2)
    expect(data.kdf).toEqual({
      algo: 'argon2id',
      salt: account.kdf_salt,
      hkdf_salt: account.hkdf_salt,
      m: config.argon2.kdf.memoryCost,
      t: config.argon2.kdf.timeCost,
      p: config.argon2.kdf.parallelism
    })
  })

  it('answers like a login, with a session that works', async () => {
    const account = newAccount(login)
    const { body: registered } = await register(account)
    const { body: loggedIn } = await logIn(account)
    expect(Object.keys(registered).sort()).toEqual(Object.keys(loggedIn).sort())
    expect(registered).toMatchObject({ wrapped_mk: null, key_id: null })

    const session = await api.request('GET', '/auth/session', {
      token: registered.token
    })
    expect(session.status).toBe(200)
    expect(session.body.user_id).toBe(registered.user_id)
  })

  it('signs in with the last try that the address has left', async () => {
    const account = newAccount(login)
    const { maxAttempts } = config.rateLimit.auth
    for (let i = 1; i < maxAttempts; i++) {
      expect((await logIn(account)).status).toBe(401)
    }
    const res = await register(account)
    expect(res.status).toBe(201)
    expect(res.body.token).toBeString()
    // Passwords cannot be guessed more often than before
    expect((await logIn(account)).status).toBe(429)
  })

  it('still says that the account exists if opening a session fails', async () => {
    const account = newAccount(login)
    const errors = catchErrors()
    const broken = spyOn(sessionRepository, 'createSession')
    broken.mockImplementation(() => {
      throw new Error('disk full')
    })
    const res = await register(account)
    broken.mockRestore()
    expect(errors).toEqual([
      'Opening a session after the registration failed: disk full'
    ])
    expect(res.status).toBe(201)
    const data = res.body
    expect(Object.keys(data).sort()).toEqual(['auth_scheme', 'kdf', 'user_id'])
    expect((await logIn(account)).status).toBe(200)
  })

  it('returns 409 when the login already exists', async () => {
    await register(newAccount(login))
    const res = await register(newAccount(login))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('Login already exists')
  })

  it.each([
    ['too short', 'ab', '3 characters'],
    ['too long', 'a'.repeat(256), '255 characters'],
    ['missing', undefined, '']
  ])('returns 400 for a login that is %s', async (_name, value, message) => {
    const res = await register({ ...newAccount(login), login: value })
    expect(res.status).toBe(400)
    const data = res.body
    expect(data.error).toBe('Invalid input')
    expect(data.details.login[0]).toContain(message)
  })

  it('trims whitespace from the login', async () => {
    expect((await register(newAccount(`  ${login}  `))).status).toBe(201)
    expect((await register(newAccount(login))).status).toBe(409)
  })

  it('generates unique user IDs', async () => {
    const first = (await register(newAccount(login))).body
    const second = (await register(newAccount('bob@example.com'))).body
    expect(first.user_id).not.toBe(second.user_id)
  })
})
