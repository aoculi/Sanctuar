// GET /vault/manifest
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()

const get = (token: string) => api.request('GET', '/vault/manifest', { token })

// Without a session that works: protected-routes.test.ts
describe('GET /vault/manifest', () => {
  beforeEach(api.reset)

  it('returns exactly what was saved, in every session of the account', async () => {
    const alice = await signUp(api)
    const manifest = manifestBody(1, 'x'.repeat(10_000))
    const saved = await saveManifest(api, alice.token, manifest)

    for (const token of [alice.token, await signIn(api, alice)]) {
      const { status, body } = await get(token)
      expect(status).toBe(200)
      // vault_id, version, etag and updated_at are those the save answered with
      expect(body).toEqual({ ...saved.body, ...manifest, size: 10_000 })
    }
  })

  it('returns 404 while nothing is saved, with or without a vault', async () => {
    const { token } = await signUp(api)
    expect(await get(token)).toMatchObject({
      status: 404,
      body: { error: 'Manifest not found' }
    })
    await api.request('GET', '/vault', { token })
    expect((await get(token)).status).toBe(404)
  })

  it('shows another account nothing', async () => {
    const alice = await signUp(api, 'alice')
    const bob = await signUp(api, 'bob')
    await saveManifest(api, alice.token, manifestBody(1))
    expect((await get(bob.token)).status).toBe(404)
  })
})
