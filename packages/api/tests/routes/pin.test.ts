// The server's half of a PIN unlock
import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { config } from '../../src/config'
import { testUsers } from '../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../helpers/setup'
import { addPasswordAccount } from '../helpers/auth'

const { db, sqlite } = createTestDatabase()
mock.module('../../src/database/db', () => ({ db }))

const { app } = await import('../../src/app')
const { clearRateLimits } =
  await import('../../src/middleware/rate-limit.middleware')

const key = () => randomBytes(32).toString('base64')
const ID = 'device-0123456789ab'

function request(method: string, path: string, token?: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
}

async function newSession(credentials: { login: string; password: string }) {
  clearRateLimits()
  await addPasswordAccount(sqlite, credentials)
  const res = await request('POST', '/auth/login', undefined, credentials)
  return ((await res.json()) as { token: string }).token
}

let token: string
const proof = key()
const share = key()
const set = (id = ID, body: unknown = { proof, share }, as = token) =>
  request('PUT', `/pin/${id}`, as, body)
const unlock = (withProof: string, id = ID, as = token) =>
  request('POST', `/pin/${id}/unlock`, as, { proof: withProof })

beforeEach(async () => {
  clearDatabase(sqlite)
  token = await newSession(testUsers.alice)
  expect((await set()).status).toBe(200)
})

describe('PIN share', () => {
  it('is returned for the right PIN, as often as needed', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await unlock(proof)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ share })
    }
  })

  it('is gone for good after three wrong PINs', async () => {
    for (const attempts_left of [2, 1, 0]) {
      const res = await unlock(key())
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({
        error: 'Invalid PIN',
        details: { attempts_left }
      })
    }
    expect((await unlock(proof)).status).toBe(404)
    expect(sqlite.query('SELECT * FROM device_pins').all()).toEqual([])
  })

  it('counts parallel attempts one by one', async () => {
    const all = await Promise.all(
      Array.from({ length: 10 }, () => unlock(key()))
    )
    expect(all.filter((res) => res.status === 403)).toHaveLength(3)
    expect((await unlock(proof)).status).toBe(404)
  })

  it('forgets wrong PINs after the right one', async () => {
    await unlock(key())
    await unlock(key())
    expect((await unlock(proof)).status).toBe(200)
    await unlock(key())
    await unlock(key())
    expect((await unlock(proof)).status).toBe(200)
  })

  it('can be replaced, which ends the earlier one', async () => {
    const next = { proof: key(), share: key() }
    await unlock(key())
    expect((await set(ID, next)).status).toBe(200)
    expect(await (await unlock(next.proof)).json()).toEqual({
      share: next.share
    })
    expect((await unlock(proof)).status).toBe(403)
  })

  it('can be deleted', async () => {
    expect((await request('DELETE', `/pin/${ID}`, token)).status).toBe(200)
    expect((await unlock(proof)).status).toBe(404)
  })

  it('does not store the proof', () => {
    const row = sqlite
      .query<{ proof_hash: string }, []>('SELECT * FROM device_pins')
      .get()!
    expect(row.proof_hash).toStartWith('sha256$')
    expect(row.proof_hash).not.toContain(proof)
  })

  it('belongs to one account', async () => {
    const bob = await newSession(testUsers.bob)
    expect((await unlock(proof, ID, bob)).status).toBe(404)
    await request('DELETE', `/pin/${ID}`, bob)
    await set(ID, { proof: key(), share: key() }, bob)
    expect(await (await unlock(proof)).json()).toEqual({ share })
  })

  it('needs a session that has not ended', async () => {
    expect((await set(ID, { proof, share }, '')).status).toBe(401)
    await request('POST', '/auth/logout', token)
    expect((await unlock(proof)).status).toBe(401)
  })

  it('keeps a limited number per account, dropping the oldest', async () => {
    sqlite.run('UPDATE device_pins SET updated_at = 1')
    for (let i = 0; i < config.pin.maxPerUser; i++) {
      await set(`another-device-${i.toString().padStart(3, '0')}`)
    }
    expect((await unlock(proof)).status).toBe(404)
    expect((await unlock(proof, 'another-device-000')).status).toBe(200)
  })

  it('does not drop one that is in use', async () => {
    sqlite.run('UPDATE device_pins SET updated_at = 1')
    await set('unused-device-000')
    sqlite.run("UPDATE device_pins SET updated_at = 2 WHERE pin_id LIKE 'un%'")
    await unlock(proof)
    for (let i = 1; i < config.pin.maxPerUser; i++) {
      await set(`another-device-${i.toString().padStart(3, '0')}`)
    }
    expect((await unlock(proof)).status).toBe(200)
    expect((await unlock(proof, 'unused-device-000')).status).toBe(404)
  })

  it.each([
    ['a short proof', ID, { proof: 'AAAA', share }],
    ['no share', ID, { proof }],
    ['a short id', 'short', { proof, share }]
  ])('refuses %s', async (_name, id, body) => {
    expect((await set(id, body)).status).toBe(400)
  })
})
