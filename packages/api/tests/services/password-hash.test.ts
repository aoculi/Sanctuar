// Server-side password hash cost, upgrade at login and timing
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Algorithm, hash } from '@node-rs/argon2'
import { Hono } from 'hono'
import { config } from '../../src/config'
import { needsRehash, verifyPassword } from '../../src/libs/crypto'
import { addPasswordAccount } from '../helpers/auth'
import { testUsers } from '../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../src/database/db', () => ({ db }))

const authRoutes = (await import('../../src/routes/auth.routes')).default
const { clearRateLimits } =
  await import('../../src/middleware/rate-limit.middleware')

describe('password hashes', () => {
  const app = new Hono().route('/auth', authRoutes)
  const { alice } = testUsers
  const concurrency = { ...config.argon2.concurrency }

  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  const storedHash = () =>
    sqlite
      .query<{ auth_hash: string }, []>('SELECT auth_hash FROM users')
      .get()!.auth_hash

  /** Store the kind of hash that accounts have from before: 512 MB, t=3 */
  async function useLegacyHash() {
    const legacy = await hash(alice.password, {
      algorithm: Algorithm.Argon2id,
      memoryCost: 524288,
      timeCost: 3,
      parallelism: 1,
      outputLen: 32
    })
    sqlite.run('UPDATE users SET auth_hash = ?', [legacy])
    return legacy
  }

  beforeEach(async () => {
    clearDatabase(sqlite)
    clearRateLimits()
    await addPasswordAccount(sqlite, alice)
  })

  afterEach(() => {
    Object.assign(config.argon2.concurrency, concurrency)
    clearDatabase(sqlite)
  })

  it('accepts an existing 512 MB hash and upgrades it at login', async () => {
    const legacy = await useLegacyHash()
    expect(needsRehash(legacy)).toBe(true)

    expect((await post('/auth/login', alice)).status).toBe(200)
    const upgraded = storedHash()
    expect(upgraded).not.toBe(legacy)
    expect(needsRehash(upgraded)).toBe(false)
    expect(await verifyPassword(upgraded, alice.password)).toBe(true)

    // Nothing left to upgrade
    expect((await post('/auth/login', alice)).status).toBe(200)
    expect(storedHash()).toBe(upgraded)
  })

  it('does not touch the hash when the password is wrong', async () => {
    const legacy = await useLegacyHash()
    const res = await post('/auth/login', { ...alice, password: 'WrongPass1!' })
    expect(res.status).toBe(401)
    expect(storedHash()).toBe(legacy)
  })

  it('answers 503 instead of hashing without bound', async () => {
    config.argon2.concurrency.memoryBudget = config.argon2.auth.memoryCost
    config.argon2.concurrency.maxQueued = 1

    const responses = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        post('/auth/login', { login: `nobody${i}`, password: 'WrongPass1!' })
      )
    )
    const statuses = responses.map((res) => res.status).sort()
    expect(statuses).toEqual([401, 401, 503, 503])
    const busy = responses.find((res) => res.status === 503)!
    expect(busy.headers.get('Retry-After')).toBe('5')
  })

  it('takes as long for an unknown account as for a wrong password', async () => {
    const time = async (login: string) => {
      const start = performance.now()
      const res = await post('/auth/login', { login, password: 'WrongPass1!' })
      expect(res.status).toBe(401)
      return performance.now() - start
    }
    const known = Math.min(await time(alice.login), await time(alice.login))
    const unknown = Math.min(await time('nobody'), await time('nobody'))
    // Without the extra work an unknown account answers in under 1%
    expect(unknown).toBeGreaterThan(known / 3)
  })
})
