import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'
import { config } from '../../../src/config'
import {
  addPasswordAccount,
  ACCESS_TOKEN_TTL_MS,
  getDbSessionExpiresAt,
  getJwtId,
  SESSION_TTL_MS
} from '../../helpers/auth'
import { invalidCredentials, testUsers } from '../../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

// Create test database
const { db, sqlite } = createTestDatabase()

// Mock db module
mock.module('../../../src/database/db', () => ({ db }))

// Import routes after mocking
const authRoutes = (await import('../../../src/routes/auth.routes')).default
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')

describe('POST /auth/login', () => {
  const app = new Hono().route('/auth', authRoutes)
  const client = testClient(app) as any

  beforeEach(async () => {
    clearDatabase(sqlite)
    clearRateLimits()
    // Register a test user
    await addPasswordAccount(sqlite, testUsers.alice)
  })

  afterEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  it('should login successfully with correct credentials', async () => {
    const before = Date.now()
    const res = await client.auth.login.$post({
      json: testUsers.alice
    })

    expect(res.status).toBe(200)
    const data: any = await res.json()
    expect(data).toHaveProperty('user_id')
    expect(data).toHaveProperty('token')
    expect(data).toHaveProperty('expires_at')
    expect(data).toHaveProperty('created_at')
    expect(data).toHaveProperty('kdf')
    expect(data).toHaveProperty('wrapped_mk')
    expect(data.wrapped_mk).toBeNull()
    expect(data.token).toBeTruthy()
    expect(typeof data.expires_at).toBe('number')
    expect(typeof data.created_at).toBe('number')
    expect(data.expires_at).toBeGreaterThan(Date.now())
    expect(data.created_at).toBeGreaterThanOrEqual(before)
    expect(data.created_at).toBeLessThanOrEqual(Date.now())
  })

  it('should return 401 for wrong password', async () => {
    const res = await client.auth.login.$post({
      json: {
        login: testUsers.alice.login,
        password: 'WrongPassword123!'
      }
    })

    expect(res.status).toBe(401)
    const data: any = await res.json()
    expect(data.error).toBe('Invalid credentials')
  })

  it('should return 401 for non-existent user', async () => {
    const res = await client.auth.login.$post({
      json: {
        login: 'nonexistent@example.com',
        password: 'SomePass123!'
      }
    })

    expect(res.status).toBe(401)
    const data: any = await res.json()
    expect(data.error).toBe('Invalid credentials')
  })

  it('should return 400 for invalid input (short password)', async () => {
    const res = await client.auth.login.$post({
      json: invalidCredentials.shortPassword as any
    })

    expect(res.status).toBe(400)
    const data: any = await res.json()
    expect(data.error).toBe('Invalid input')
  })

  it('should return 400 for missing fields', async () => {
    const res = await client.auth.login.$post({
      json: invalidCredentials.missingPassword as any
    })

    expect(res.status).toBe(400)
    const data: any = await res.json()
    expect(data.error).toBe('Invalid input')
  })

  it('should return the KDF parameters of the account', async () => {
    const loginRes = await client.auth.login.$post({ json: testUsers.alice })
    const { kdf }: any = await loginRes.json()
    const { kdf_salt } = sqlite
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

  it('should generate different tokens for multiple logins', async () => {
    const login1 = await client.auth.login.$post({ json: testUsers.alice })
    const data1: any = await login1.json()

    const login2 = await client.auth.login.$post({ json: testUsers.alice })
    const data2: any = await login2.json()

    expect(data1.token).not.toBe(data2.token)
  })

  it('should return user_id consistently across logins', async () => {
    const login1 = await client.auth.login.$post({ json: testUsers.alice })
    const data1: any = await login1.json()

    const login2 = await client.auth.login.$post({ json: testUsers.alice })
    const data2: any = await login2.json()

    expect(data1.user_id).toBe(data2.user_id)
  })

  it('should set expires_at within access token TTL (~1 hour)', async () => {
    const before = Date.now()
    const res = await client.auth.login.$post({ json: testUsers.alice })
    const data: any = await res.json()

    expect(data.expires_at).toBeGreaterThan(before)
    expect(data.expires_at).toBeLessThanOrEqual(
      before + ACCESS_TOKEN_TTL_MS() + 5000
    )
  })

  it('should persist a longer server session in the database than access token expiry', async () => {
    const res = await client.auth.login.$post({ json: testUsers.alice })
    const data: any = await res.json()
    const jwtId = getJwtId(data.token)
    const dbExpiresAt = getDbSessionExpiresAt(sqlite, jwtId)

    expect(dbExpiresAt).toBeDefined()
    expect(dbExpiresAt!).toBeGreaterThan(data.expires_at)
    expect(dbExpiresAt! - data.created_at).toBeGreaterThanOrEqual(
      SESSION_TTL_MS() - 5000
    )
  })
})
