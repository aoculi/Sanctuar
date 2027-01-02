// Changing the vault key along with the password
import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { testUsers } from '../../helpers/fixtures'
import {
  newAccount,
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../../src/database/db', () => ({ db }))

const { app } = await import('../../../src/app')
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')

const b64 = (length: number) => randomBytes(length).toString('base64')
const request = (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {}
) =>
  app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
const read = async (res: Response | Promise<Response>) =>
  (await (await res).json()) as any

const save = (token: string, version: number, etag?: string, more = {}) =>
  request(
    'PUT',
    '/vault/manifest',
    token,
    { version, nonce: b64(24), ciphertext: b64(200), ...more },
    etag ? { 'If-Match': etag } : {}
  )

/** Everything about the account, to see that a refused change left no trace */
const snapshot = () =>
  JSON.stringify(
    ['users', 'sessions', 'manifests', 'manifest_history', 'device_pins'].map(
      (table) => sqlite.query(`SELECT * FROM ${table}`).all()
    )
  )

let account: ReturnType<typeof newAccount>
let token: string
let etag: string

const logIn = (auth_key: string) =>
  request('POST', '/auth/login', undefined, { login: account.login, auth_key })

const rekeyBody = (overrides = {}) => ({
  auth_key: account.auth_key,
  new_auth_key: randomLoginKey(),
  new_kdf_salt: newKdfSalt(),
  wrapped_mk: randomWrappedMk(),
  key_id: b64(16),
  previous_key_id: null,
  old_keys: b64(120),
  etag,
  manifest: { version: 3, nonce: b64(24), ciphertext: b64(200) },
  ...overrides
})

beforeEach(async () => {
  clearDatabase(sqlite)
  clearRateLimits()
  account = newAccount(testUsers.alice.login)
  await request('POST', '/auth/register', undefined, account)
  token = (await read(logIn(account.auth_key))).token
  await request('POST', '/user/wmk', token, { wrapped_mk: randomWrappedMk() })
  const first = await read(save(token, 1))
  etag = (await read(save(token, 2, first.etag))).etag
  await request('PUT', `/pin/${'p'.repeat(24)}`, token, {
    proof: b64(32),
    share: b64(32)
  })
})

describe('POST /auth/rekey', () => {
  it('replaces the login, the key and the vault, and ends the rest', async () => {
    const other = (await read(logIn(account.auth_key))).token
    const body = rekeyBody()
    const answer = await read(request('POST', '/auth/rekey', token, body))
    expect(answer).toMatchObject({
      wrapped_mk: body.wrapped_mk,
      key_id: body.key_id
    })
    expect(answer.kdf.salt).toBe(body.new_kdf_salt)

    for (const old of [token, other]) {
      const refused = await read(request('GET', '/vault/manifest', old))
      expect(refused.code).toBe('session_revoked')
    }
    expect((await logIn(account.auth_key)).status).toBe(401)
    expect((await read(logIn(body.new_auth_key))).key_id).toBe(body.key_id)

    const now = answer.token
    expect(await read(request('GET', '/vault/manifest', now))).toMatchObject({
      ...body.manifest,
      etag: answer.manifest_etag
    })
    const { versions } = await read(request('GET', '/vault/history', now))
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1])
    expect(await read(request('GET', '/vault/keys', now))).toEqual({
      key_id: body.key_id,
      old_keys: body.old_keys
    })
    expect(sqlite.query('SELECT * FROM device_pins').all()).toEqual([])
  })

  it('then refuses what is encrypted with another key', async () => {
    const body = rekeyBody()
    const now = (await read(request('POST', '/auth/rekey', token, body))).token
    const current = (await read(request('GET', '/vault/manifest', now))).etag

    for (const more of [{}, { key_id: b64(16) }]) {
      const res = await save(now, 4, current, more)
      expect(res.status).toBe(403)
      expect((await read(res)).error).toContain('sign in again')
    }
    const { key_id } = body
    expect((await save(now, 4, current, { key_id })).status).toBe(200)
  })

  it('a later password change keeps the key and the ones before it', async () => {
    const body = rekeyBody()
    const now = (await read(request('POST', '/auth/rekey', token, body))).token
    const answer = await read(
      request('POST', '/auth/password', now, {
        auth_key: body.new_auth_key,
        new_auth_key: randomLoginKey(),
        new_kdf_salt: newKdfSalt(),
        wrapped_mk: randomWrappedMk()
      })
    )
    expect(answer.key_id).toBe(body.key_id)
    expect(
      (await read(request('GET', '/vault/keys', answer.token))).old_keys
    ).toBe(body.old_keys)
  })

  it.each([
    ['the vault changed meanwhile', { etag: 'older' }, 409],
    [
      'the version is not the next one',
      { manifest: { version: 5, nonce: b64(24), ciphertext: b64(9) } },
      409
    ],
    [
      'the manifest is not base64',
      { manifest: { version: 3, nonce: b64(24), ciphertext: '??' } },
      400
    ],
    [
      'the manifest is too large',
      {
        manifest: {
          version: 3,
          nonce: b64(24),
          ciphertext: b64(5 * 1024 * 1024 + 3)
        }
      },
      413
    ],
    ['the login key is wrong', { auth_key: randomLoginKey() }, 403],
    ['the earlier keys are not those', { previous_key_id: b64(16) }, 409],
    ['there is no key ID', { key_id: undefined }, 400]
  ])('changes nothing if %s', async (_name, overrides, status) => {
    const before = snapshot()
    const res = await request(
      'POST',
      '/auth/rekey',
      token,
      rekeyBody(overrides)
    )
    expect(res.status).toBe(status)
    expect((await read(res)).code).toBe(
      'etag' in overrides ? 'vault_changed' : undefined
    )
    expect(snapshot()).toBe(before)
  })

  it('needs a vault, and a session', async () => {
    sqlite.run('DELETE FROM manifests')
    const before = snapshot()
    const res = await request('POST', '/auth/rekey', token, rekeyBody())
    expect(res.status).toBe(409)
    expect(snapshot()).toBe(before)
    const anonymous = await request(
      'POST',
      '/auth/rekey',
      undefined,
      rekeyBody()
    )
    expect(anonymous.status).toBe(401)
  })
})

it('an account whose key never changed has no name for it', async () => {
  expect(await read(request('GET', '/vault/keys', token))).toEqual({
    key_id: null,
    old_keys: null
  })
  // Earlier extensions do not send one
  expect((await save(token, 3, etag)).status).toBe(200)
})
