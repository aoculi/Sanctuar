import { beforeEach, describe, expect, it, mock } from 'bun:test'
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
