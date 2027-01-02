// The maximum length of a session, and the deletion of old ones
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn
} from 'bun:test'
import { Hono } from 'hono'
import { config } from '../../src/config'
import { parseExpirationToMs } from '../../src/libs/jwt'
import { getJwtId } from '../helpers/auth'
import { testUsers } from '../helpers/fixtures'
import { newAccount } from '../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../src/database/db', () => ({ db }))

const authRoutes = (await import('../../src/routes/auth.routes')).default
const { cleanUpSessions } =
  await import('../../src/services/session-cleanup.service')
const sessionRepository =
  await import('../../src/repositories/session.repository')
const { clearRateLimits } =
  await import('../../src/middleware/rate-limit.middleware')

const DAY = 24 * 60 * 60 * 1000
const MAX_AGE = parseExpirationToMs(config.jwt.sessionMaxAge)
const KEPT_FOR = parseExpirationToMs(config.jwt.sessionKeptFor)

const app = new Hono().route('/auth', authRoutes)
const request = (method: string, path: string, body?: unknown, token = '') =>
  app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })

const account = newAccount(testUsers.alice.login)

async function logIn(): Promise<string> {
  const { login, auth_key } = account
  const res = await request('POST', '/auth/login', { login, auth_key })
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}

const change = (token: string, column: string, value: number) =>
  sqlite.run(`UPDATE sessions SET ${column} = ? WHERE jwt_id = ?`, [
    value,
    getJwtId(token)
  ])
const codeOf = async (res: Response) =>
  ((await res.json()) as { code?: string }).code
const countSessions = () =>
  sqlite.query<{ n: number }, []>('SELECT count(*) n FROM sessions').get()!.n

beforeEach(async () => {
  clearDatabase(sqlite)
  clearRateLimits()
  await request('POST', '/auth/register', account)
  // Each test opens its own
  sqlite.run('DELETE FROM sessions')
})
afterEach(() => mock.restore())

describe('the maximum length of a session', () => {
  it('refuses a session that started too long ago, however much it is used', async () => {
    const token = await logIn()
    change(token, 'created_at', Date.now() - MAX_AGE + DAY)
    expect(
      (await request('POST', '/auth/refresh', undefined, token)).status
    ).toBe(200)

    change(token, 'created_at', Date.now() - MAX_AGE - 1000)
    for (const [method, path] of [
      ['POST', '/auth/refresh'],
      ['GET', '/auth/session'],
      ['GET', '/auth/sessions']
    ]) {
      const res = await request(method, path, undefined, token)
      expect(res.status).toBe(401)
      expect(await codeOf(res)).toBe('session_too_old')
    }
  })

  it('still tells a device that was signed out, or not used for a month', async () => {
    const token = await logIn()
    change(token, 'created_at', Date.now() - MAX_AGE - 1000)
    change(token, 'expires_at', Date.now() - 1000)
    expect(
      await codeOf(await request('POST', '/auth/refresh', undefined, token))
    ).toBe('session_expired')
    change(token, 'revoked_at', Date.now())
    expect(
      await codeOf(await request('POST', '/auth/refresh', undefined, token))
    ).toBe('session_revoked')
  })

  it('leaves such a session out of the list', async () => {
    const old = await logIn()
    change(old, 'created_at', Date.now() - MAX_AGE - 1000)
    const res = await request('GET', '/auth/sessions', undefined, await logIn())
    const { sessions } = (await res.json()) as { sessions: unknown[] }
    expect(sessions).toHaveLength(1)
  })
})

describe('cleanUpSessions', () => {
  it('deletes only sessions that were over long ago', async () => {
    const [current, expired, old] = [
      await logIn(),
      await logIn(),
      await logIn()
    ]
    change(expired, 'expires_at', Date.now() - KEPT_FOR + DAY)
    change(old, 'expires_at', Date.now() - KEPT_FOR - 1000)
    await cleanUpSessions()

    expect(countSessions()).toBe(2)
    expect(
      (await request('GET', '/auth/session', undefined, current)).status
    ).toBe(200)
    // This device still has to erase its copy, and is told so
    expect(
      await codeOf(await request('POST', '/auth/refresh', undefined, expired))
    ).toBe('session_expired')
  })

  it('does not take the server down when it fails', async () => {
    spyOn(console, 'error').mockImplementation(() => {})
    spyOn(sessionRepository, 'deleteExpiredSessions').mockRejectedValue(
      new Error('database is locked')
    )
    await cleanUpSessions()
    expect(countSessions()).toBe(0)
  })
})
