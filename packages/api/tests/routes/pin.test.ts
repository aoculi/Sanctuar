// The server's half of a PIN unlock
import { beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { config } from '../../src/config'
import { signUp } from '../helpers/accounts'
import { createTestApi } from '../helpers/api'

const api = createTestApi()
const { sqlite } = api

const key = () => randomBytes(32).toString('base64')
const ID = 'device-0123456789ab'

let token: string
const proof = key()
const share = key()
const set = (id = ID, body: unknown = { proof, share }, as = token) =>
  api.request('PUT', `/pin/${id}`, { token: as, body })
const unlock = (withProof: string, id = ID, as = token) =>
  api.request('POST', `/pin/${id}/unlock`, {
    token: as,
    body: { proof: withProof }
  })

beforeEach(async () => {
  api.reset()
  token = (await signUp(api)).token
  expect((await set()).status).toBe(200)
})

describe('PIN share', () => {
  it('is returned for the right PIN, as often as needed', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await unlock(proof)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ share })
    }
  })

  it('is gone for good after three wrong PINs', async () => {
    for (const attempts_left of [2, 1, 0]) {
      const res = await unlock(key())
      expect(res.status).toBe(403)
      expect(res.body).toEqual({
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
    expect((await unlock(next.proof)).body).toEqual({
      share: next.share
    })
    expect((await unlock(proof)).status).toBe(403)
  })

  it('can be deleted', async () => {
    expect((await api.request('DELETE', `/pin/${ID}`, { token })).status).toBe(
      200
    )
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
    const bob = (await signUp(api, 'bob')).token
    expect((await unlock(proof, ID, bob)).status).toBe(404)
    await api.request('DELETE', `/pin/${ID}`, { token: bob })
    await set(ID, { proof: key(), share: key() }, bob)
    expect((await unlock(proof)).body).toEqual({ share })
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

  it('refuses a body that is not JSON', async () => {
    const response = await api.app.request(`/pin/${ID}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: '{"proof":'
    })
    expect(response.status).toBe(400)
  })
})
