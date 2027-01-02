// Changing the vault key along with the password
import { beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import {
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()
const { sqlite } = api

const b64 = (length: number) => randomBytes(length).toString('base64')
const read = async (answer: ReturnType<typeof api.request>) =>
  (await answer).body

/** Everything about the account, to see that a refused change left no trace */
const snapshot = () =>
  JSON.stringify(
    ['users', 'sessions', 'manifests', 'manifest_history', 'device_pins'].map(
      (table) => sqlite.query(`SELECT * FROM ${table}`).all()
    )
  )

let account: Awaited<ReturnType<typeof signUp>>
let token: string
let etag: string

const logIn = (auth_key: string) =>
  api.request('POST', '/auth/login', {
    body: { login: account.login, auth_key }
  })

const rekeyBody = (overrides = {}) => ({
  auth_key: account.loginKey,
  new_auth_key: randomLoginKey(),
  new_kdf_salt: newKdfSalt(),
  wrapped_mk: randomWrappedMk(),
  key_id: b64(16),
  previous_key_id: null,
  old_keys: b64(120),
  etag,
  manifest: manifestBody(3),
  ...overrides
})

beforeEach(async () => {
  api.reset()
  account = await signUp(api)
  token = account.token
  await api.request('POST', '/user/wmk', {
    token,
    body: { wrapped_mk: randomWrappedMk() }
  })
  const first = await saveManifest(api, token, manifestBody(1))
  const second = await saveManifest(
    api,
    token,
    manifestBody(2),
    first.body.etag
  )
  etag = second.body.etag
  await api.request('PUT', `/pin/${'p'.repeat(24)}`, {
    token,
    body: { proof: b64(32), share: b64(32) }
  })
})

describe('POST /auth/rekey', () => {
  it('replaces the login, the key and the vault, and ends the rest', async () => {
    const other = await signIn(api, account)
    // More than fits into the requests that do not hold the vault
    const manifest = { ...manifestBody(3), ciphertext: b64(20_000) }
    const body = rekeyBody({ manifest })
    const answer = await read(
      api.request('POST', '/auth/rekey', { token, body })
    )
    expect(answer).toMatchObject({
      wrapped_mk: body.wrapped_mk,
      key_id: body.key_id
    })
    expect(answer.kdf.salt).toBe(body.new_kdf_salt)

    for (const old of [token, other]) {
      const refused = await read(
        api.request('GET', '/vault/manifest', { token: old })
      )
      expect(refused.code).toBe('session_revoked')
    }
    expect((await logIn(account.loginKey)).status).toBe(401)
    expect((await read(logIn(body.new_auth_key))).key_id).toBe(body.key_id)

    const now = answer.token
    expect(
      await read(api.request('GET', '/vault/manifest', { token: now }))
    ).toMatchObject({
      ...body.manifest,
      etag: answer.manifest_etag
    })
    const { versions } = await read(
      api.request('GET', '/vault/history', { token: now })
    )
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1])
    expect(
      await read(api.request('GET', '/vault/keys', { token: now }))
    ).toEqual({
      key_id: body.key_id,
      old_keys: body.old_keys
    })
    expect(sqlite.query('SELECT * FROM device_pins').all()).toEqual([])
  })

  it('then refuses what is encrypted with another key', async () => {
    const body = rekeyBody()
    const now = (
      await read(api.request('POST', '/auth/rekey', { token, body }))
    ).token
    const current = (
      await read(api.request('GET', '/vault/manifest', { token: now }))
    ).etag

    for (const more of [{}, { key_id: b64(16) }]) {
      const res = await saveManifest(
        api,
        now,
        { ...manifestBody(4), ...more },
        current
      )
      expect(res.status).toBe(403)
      expect(res.body.error).toContain('sign in again')
    }
    const { key_id } = body
    expect(
      (await saveManifest(api, now, { ...manifestBody(4), key_id }, current))
        .status
    ).toBe(200)
  })

  it('a later password change keeps the key and the ones before it', async () => {
    const body = rekeyBody()
    const now = (
      await read(api.request('POST', '/auth/rekey', { token, body }))
    ).token
    const answer = await read(
      api.request('POST', '/auth/password', {
        token: now,
        body: {
          auth_key: body.new_auth_key,
          new_auth_key: randomLoginKey(),
          new_kdf_salt: newKdfSalt(),
          wrapped_mk: randomWrappedMk()
        }
      })
    )
    expect(answer.key_id).toBe(body.key_id)
    expect(
      (await read(api.request('GET', '/vault/keys', { token: answer.token })))
        .old_keys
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
    const res = await api.request('POST', '/auth/rekey', {
      token,
      body: rekeyBody(overrides)
    })
    expect(res.status).toBe(status)
    expect(res.body.code).toBe(
      'etag' in overrides ? 'vault_changed' : undefined
    )
    expect(snapshot()).toBe(before)
  })

  it('needs a vault', async () => {
    sqlite.run('DELETE FROM manifests')
    const before = snapshot()
    const res = await api.request('POST', '/auth/rekey', {
      token,
      body: rekeyBody()
    })
    expect(res.status).toBe(409)
    expect(snapshot()).toBe(before)
  })
})

it('an account whose key never changed has no name for it', async () => {
  expect(await read(api.request('GET', '/vault/keys', { token }))).toEqual({
    key_id: null,
    old_keys: null
  })
  // Earlier extensions do not send one
  expect((await saveManifest(api, token, manifestBody(3), etag)).status).toBe(
    200
  )
})
