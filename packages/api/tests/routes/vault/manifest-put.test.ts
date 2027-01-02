// PUT /vault/manifest
import { beforeEach, describe, expect, it } from 'bun:test'
import { config } from '../../../src/config'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()

// Without a session that works: protected-routes.test.ts
// Two saves at once: manifest-concurrency.test.ts
describe('PUT /vault/manifest', () => {
  let token: string

  beforeEach(async () => {
    api.reset()
    token = (await signUp(api)).token
  })

  const save = (body: object, etag?: string) =>
    saveManifest(api, token, body, etag)

  it('makes the vault with the first save', async () => {
    const { status, body } = await save(manifestBody(1, 'twelve bytes'))
    expect(status).toBe(201)
    expect(body.version).toBe(1)
    expect(body.etag).toBeString()

    const vault = await api.request('GET', '/vault', { token })
    expect(vault.body).toEqual({
      vault_id: body.vault_id,
      version: 1,
      bytes_total: 12,
      has_manifest: true,
      updated_at: body.updated_at
    })
  })

  it('accepts a save made from the last version, from any session', async () => {
    const alice = await signUp(api, 'another alice')
    const first = await saveManifest(api, alice.token, manifestBody(1))
    const second = await saveManifest(
      api,
      await signIn(api, alice),
      manifestBody(2),
      first.body.etag
    )
    expect(second).toMatchObject({
      status: 200,
      body: { version: 2, vault_id: first.body.vault_id }
    })
    const third = await saveManifest(
      api,
      alice.token,
      manifestBody(3),
      second.body.etag
    )
    expect(third).toMatchObject({ status: 200, body: { version: 3 } })
  })

  it.each([
    ['without the ETag of the last version', 2, undefined, 'If-Match'],
    ['with another ETag', 2, 'wrong_etag', 'ETag'],
    ['that skips a version', 3, undefined, 'Version conflict'],
    ['with the version that is there already', 1, undefined, 'Version conflict']
  ])('refuses a save %s', async (_, version, etag, message) => {
    await save(manifestBody(1))
    const { status, body } = await save(manifestBody(version), etag)
    expect(status).toBe(409)
    expect(body.error).toContain(message)
    const saved = await api.request('GET', '/vault/manifest', { token })
    expect(saved.body.version).toBe(1)
  })

  it('refuses a first save that is not version 1', async () => {
    const { status, body } = await save(manifestBody(2))
    expect(status).toBe(409)
    expect(body.error).toContain('Version conflict')
  })

  it.each(['nonce', 'ciphertext'])(
    'refuses a %s that is not base64',
    async (field) => {
      const { status, body } = await save({
        ...manifestBody(1),
        [field]: 'not-valid-base64!!!'
      })
      expect(status).toBe(400)
      expect(body.error).toContain('base64')
    }
  )

  it.each([
    ['version', undefined],
    ['version', 0],
    ['version', -1],
    ['nonce', undefined],
    ['ciphertext', undefined]
  ])('refuses a save with %s: %p', async (field, value) => {
    const { status, body } = await save({ ...manifestBody(1), [field]: value })
    expect(status).toBe(400)
    expect(Object.keys(body.details)).toEqual([field])
  })

  it('accepts a vault of 5,000,000 bytes, and not one more', async () => {
    expect(config.manifest.maxSize).toBe(5_000_000)
    const tooLarge = await save(manifestBody(1, 'x'.repeat(5_000_001)))
    expect(tooLarge).toMatchObject({
      status: 413,
      body: { error: 'Manifest exceeds maximum size' }
    })

    const largest = manifestBody(1, 'x'.repeat(5_000_000))
    expect((await save(largest)).status).toBe(201)
    const saved = await api.request('GET', '/vault/manifest', { token })
    expect(saved.body.size).toBe(5_000_000)
    // Not toBe(): a failure would print all of it
    expect(saved.body.ciphertext === largest.ciphertext).toBe(true)
  })

  it('keeps the vaults of two accounts apart', async () => {
    const bob = await signUp(api, 'bob')
    const manifest = manifestBody(1)
    const ofAlice = await save(manifest)
    const ofBob = await saveManifest(api, bob.token, manifest)
    expect(ofBob.status).toBe(201)
    expect(ofBob.body.vault_id).not.toBe(ofAlice.body.vault_id)
    expect(ofBob.body.etag).not.toBe(ofAlice.body.etag)
  })
})
