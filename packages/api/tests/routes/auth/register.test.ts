import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'
import { config } from '../../../src/config'
import { testUsers } from '../../helpers/fixtures'
import { newAccount } from '../../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

// Create test database
const { db, sqlite } = createTestDatabase()

// Mock db module
mock.module('../../../src/database/db', () => ({ db }))

// Import routes after mocking
const authRoutes = (await import('../../../src/routes/auth.routes')).default
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')
const sessionRepository =
  await import('../../../src/repositories/session.repository')

// Keys and salts that are malformed: login-key.test.ts
describe('POST /auth/register', () => {
  const app = new Hono().route('/auth', authRoutes)
  const client = testClient(app) as any
  const register = (json: unknown) => client.auth.register.$post({ json })
  const { login } = testUsers.alice

  beforeEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  it('registers a new user with the salts of the client', async () => {
    const account = newAccount(login)
    const res = await register(account)

    expect(res.status).toBe(201)
    const data: any = await res.json()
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

  const logIn = ({ login, auth_key }: ReturnType<typeof newAccount>) =>
    client.auth.login.$post({ json: { login, auth_key } })

  it('answers like a login, with a session that works', async () => {
    const account = newAccount(login)
    const registered: any = await (await register(account)).json()
    const loggedIn: any = await (await logIn(account)).json()
    expect(Object.keys(registered).sort()).toEqual(Object.keys(loggedIn).sort())
    expect(registered).toMatchObject({ wrapped_mk: null, key_id: null })

    const session = await app.request('/auth/session', {
      headers: { Authorization: `Bearer ${registered.token}` }
    })
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user_id: registered.user_id })
  })

  it('signs in with the last try that the address has left', async () => {
    const account = newAccount(login)
    const { maxAttempts } = config.rateLimit.auth
    for (let i = 1; i < maxAttempts; i++) {
      expect((await logIn(account)).status).toBe(401)
    }
    const res = await register(account)
    expect(res.status).toBe(201)
    expect((await res.json()).token).toBeString()
    // Passwords cannot be guessed more often than before
    expect((await logIn(account)).status).toBe(429)
  })

  it('still says that the account exists if opening a session fails', async () => {
    const account = newAccount(login)
    const broken = spyOn(sessionRepository, 'createSession').mockImplementation(
      () => {
        throw new Error('disk full')
      }
    )
    const res = await register(account)
    broken.mockRestore()
    expect(res.status).toBe(201)
    const data: any = await res.json()
    expect(Object.keys(data).sort()).toEqual(['auth_scheme', 'kdf', 'user_id'])
    expect((await logIn(account)).status).toBe(200)
  })

  it('returns 409 when the login already exists', async () => {
    await register(newAccount(login))
    const res = await register(newAccount(login))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('Login already exists')
  })

  it.each([
    ['too short', 'ab', '3 characters'],
    ['too long', 'a'.repeat(256), '255 characters'],
    ['missing', undefined, '']
  ])('returns 400 for a login that is %s', async (_name, value, message) => {
    const res = await register({ ...newAccount(login), login: value })
    expect(res.status).toBe(400)
    const data: any = await res.json()
    expect(data.error).toBe('Invalid input')
    expect(data.details.login[0]).toContain(message)
  })

  it('trims whitespace from the login', async () => {
    expect((await register(newAccount(`  ${login}  `))).status).toBe(201)
    expect((await register(newAccount(login))).status).toBe(409)
  })

  it('generates unique user IDs', async () => {
    const first: any = await (await register(newAccount(login))).json()
    const other = newAccount(testUsers.bob.login)
    const second: any = await (await register(other)).json()
    expect(first.user_id).not.toBe(second.user_id)
  })
})
