// GET /vault
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'

const api = createTestApi()

// Without a session that works: protected-routes.test.ts
// After a save: manifest-put.test.ts
describe('GET /vault', () => {
  beforeEach(api.reset)

  const getVault = (token: string) => api.request('GET', '/vault', { token })

  it('makes an empty vault the first time', async () => {
    const before = Date.now()
    const { token } = await signUp(api)
    const { status, body } = await getVault(token)
    expect(status).toBe(200)
    expect(body).toEqual({
      vault_id: body.vault_id,
      version: 0,
      bytes_total: 0,
      has_manifest: false,
      updated_at: body.updated_at
    })
    expect(body.vault_id).toMatch(/^vlt_/)
    expect(body.updated_at).toBeWithin(before, Date.now() + 1)
  })

  it('stays the same vault, in every session of the account', async () => {
    const alice = await signUp(api)
    const first = await getVault(alice.token)
    expect((await getVault(alice.token)).body).toEqual(first.body)
    const second = await getVault(await signIn(api, alice))
    expect(second.body).toEqual(first.body)
  })

  it('is another vault for another account', async () => {
    const alice = await getVault((await signUp(api, 'alice')).token)
    const bob = await getVault((await signUp(api, 'bob')).token)
    expect(alice.body.vault_id).not.toBe(bob.body.vault_id)
  })
})
