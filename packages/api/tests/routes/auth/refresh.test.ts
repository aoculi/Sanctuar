import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'
import {
  ACCESS_TOKEN_TTL_MS,
  expireDbSession,
  getDbSessionExpiresAt,
  getJwtId,
  addAccountAndLogin,
  SESSION_TTL_MS,
  signExpiredAccessToken
} from '../../helpers/auth'
import { testUsers } from '../../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'
import { generateHeaders } from '../../helpers/utils'

const { db, sqlite } = createTestDatabase()

mock.module('../../../src/database/db', () => ({ db }))

const authRoutes = (await import('../../../src/routes/auth.routes')).default
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')

describe('POST /auth/refresh', () => {
  const app = new Hono().route('/auth', authRoutes)
  const client = testClient(app) as any

  beforeEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  afterEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  it('should refresh with a valid access token', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const before = Date.now()

    const res = await client.auth.refresh.$post(
      {},
      generateHeaders(login.token)
    )
    expect(res.status).toBe(200)

    const data = (await res.json()) as {
      token: string
      expires_at: number
      created_at: number
    }
    expect(data.token).toBeTruthy()
    expect(data.expires_at).toBeGreaterThanOrEqual(login.expires_at)
    expect(data.expires_at).toBeGreaterThan(before)
    expect(data.expires_at).toBeLessThanOrEqual(
      before + ACCESS_TOKEN_TTL_MS() + 5000
    )
    expect(data.created_at).toBeGreaterThanOrEqual(before)
    expect(data.created_at).toBeLessThanOrEqual(Date.now())

    const sessionRes = await client.auth.session.$get(
      {},
      generateHeaders(data.token)
    )
    expect(sessionRes.status).toBe(200)
  })

  it('should refresh with an expired access token while DB session is valid', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const jwtId = getJwtId(login.token)
    const expiredToken = await signExpiredAccessToken(login.user_id, jwtId)

    // Expired JWT must fail normal protected routes
    const sessionRes = await client.auth.session.$get(
      {},
      generateHeaders(expiredToken)
    )
    expect(sessionRes.status).toBe(401)

    const res = await client.auth.refresh.$post(
      {},
      generateHeaders(expiredToken)
    )
    expect(res.status).toBe(200)

    const data = (await res.json()) as { token: string; expires_at: number }
    expect(data.token).toBeTruthy()
    expect(data.token).not.toBe(expiredToken)
    expect(data.expires_at).toBeGreaterThan(Date.now())
  })

  it('should extend DB session expiry on refresh', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const jwtId = getJwtId(login.token)
    const sessionBefore = getDbSessionExpiresAt(sqlite, jwtId)
    expect(sessionBefore).toBeDefined()

    await client.auth.refresh.$post({}, generateHeaders(login.token))

    const sessionAfter = getDbSessionExpiresAt(sqlite, jwtId)
    expect(sessionAfter).toBeDefined()
    expect(sessionAfter!).toBeGreaterThanOrEqual(sessionBefore!)
  })

  it('should return access token expiry shorter than DB session expiry after login', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const jwtId = getJwtId(login.token)
    const dbExpires = getDbSessionExpiresAt(sqlite, jwtId)

    expect(dbExpires).toBeDefined()
    expect(login.expires_at).toBeLessThan(dbExpires!)
    expect(dbExpires! - login.created_at).toBeGreaterThanOrEqual(
      SESSION_TTL_MS() - 5000
    )
    expect(login.expires_at - login.created_at).toBeLessThanOrEqual(
      ACCESS_TOKEN_TTL_MS() + 5000
    )
  })

  it('should return 401 when DB session has expired', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const jwtId = getJwtId(login.token)
    expireDbSession(sqlite, jwtId)

    const expiredToken = await signExpiredAccessToken(login.user_id, jwtId)
    const res = await client.auth.refresh.$post(
      {},
      generateHeaders(expiredToken)
    )

    expect(res.status).toBe(401)
    const data = (await res.json()) as { error: string }
    expect(data.error).toBeDefined()
  })

  it('should return 401 for revoked session', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    await client.auth.logout.$post({}, generateHeaders(login.token))

    const res = await client.auth.refresh.$post(
      {},
      generateHeaders(login.token)
    )
    expect(res.status).toBe(401)
    const data = (await res.json()) as { error: string }
    expect(data.error).toBe('Session has been revoked')
  })

  it('should return 401 without Authorization header', async () => {
    const res = await client.auth.refresh.$post({})
    expect(res.status).toBe(401)
  })

  it('should return 401 for malformed token', async () => {
    const res = await client.auth.refresh.$post(
      {},
      generateHeaders('not-a-jwt')
    )
    expect(res.status).toBe(401)
  })

  it('should keep the same jwtId (jti) across refresh', async () => {
    const login = await addAccountAndLogin(sqlite, client, testUsers.alice)
    const jwtIdBefore = getJwtId(login.token)

    const refreshRes = await client.auth.refresh.$post(
      {},
      generateHeaders(login.token)
    )
    const refreshed = (await refreshRes.json()) as { token: string }

    expect(getJwtId(refreshed.token)).toBe(jwtIdBefore)
  })
})
