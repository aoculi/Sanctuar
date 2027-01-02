// PUT /vault/manifest: concurrent and interrupted saves
import { beforeEach, describe, expect, it } from 'bun:test'
import {
  getVaultMetadata,
  upsertManifest
} from '../../../src/services/vault.service'
import { signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { catchErrors } from '../../helpers/console'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()
const { sqlite } = api

describe('PUT /vault/manifest, concurrent and interrupted saves', () => {
  let token: string
  let userId: string

  const put = (version: number, content: string, etag?: string) =>
    saveManifest(api, token, manifestBody(version, content), etag)

  const savedContent = async () => {
    const { body } = await api.request('GET', '/vault/manifest', { token })
    return Buffer.from(body.ciphertext, 'base64').toString()
  }

  const vaultRows = () =>
    sqlite
      .query(
        'SELECT vault_id, version, bytes_total FROM vaults WHERE user_id = ?'
      )
      .all(userId) as {
      vault_id: string
      version: number
      bytes_total: number
    }[]

  beforeEach(async () => {
    sqlite.run('DROP TRIGGER IF EXISTS fail_vault_update')
    api.reset()
    ;({ token, userId } = await signUp(api))
  })

  // These call the service directly. Over HTTP in a single process, requests
  // happen not to overlap inside it, which is luck rather than a guarantee.
  it('accepts only one of two saves made from the same version', async () => {
    const first = await upsertManifest(userId, manifestBody(1, 'base'))

    const contents = ['from device A', 'from device B']
    const results = await Promise.allSettled(
      contents.map((content) =>
        upsertManifest(userId, manifestBody(2, content), first.output.etag)
      )
    )

    const accepted = results.findIndex((r) => r.status === 'fulfilled')
    const refused = results[1 - accepted]
    expect(refused).toMatchObject({
      status: 'rejected',
      reason: { name: 'ConflictError' }
    })
    // What is stored is the save that was accepted, not the refused one
    expect(await savedContent()).toBe(contents[accepted])
    expect(vaultRows()).toMatchObject([{ version: 2 }])
  })

  it('creates one vault, and accepts one save, for two first saves at once', async () => {
    const results = await Promise.allSettled([
      upsertManifest(userId, manifestBody(1, 'A')),
      upsertManifest(userId, manifestBody(1, 'B'))
    ])

    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected'
    ])
    expect(vaultRows()).toHaveLength(1)
  })

  it('creates one vault for simultaneous reads of a new account', async () => {
    const vaults = await Promise.all(
      [1, 2, 3].map(() => getVaultMetadata(userId))
    )

    expect(new Set(vaults.map((v) => v.vault_id)).size).toBe(1)
    expect(vaultRows()).toHaveLength(1)
  })

  it('saves nothing when the vault row cannot be updated', async () => {
    const first = (await put(1, 'base')).body
    sqlite.run(
      `CREATE TRIGGER fail_vault_update BEFORE UPDATE ON vaults
       BEGIN SELECT RAISE(ABORT, 'simulated crash'); END`
    )
    const errors = catchErrors()
    expect((await put(2, 'half saved', first.etag)).status).toBe(500)
    expect(errors).toEqual([
      'Upsert manifest failed: simulated crash',
      'Put manifest error: Failed to save manifest'
    ])
    sqlite.run('DROP TRIGGER fail_vault_update')

    expect(await savedContent()).toBe('base')
    expect((await put(2, 'retry', first.etag)).status).toBe(200)
  })

  // Left behind by a save interrupted before both rows were written together
  it('accepts the next save when the vault row is one version behind', async () => {
    const first = (await put(1, 'base')).body
    const second = (await put(2, 'second', first.etag)).body
    sqlite.run('UPDATE vaults SET version = 1')

    expect((await put(3, 'third', second.etag)).status).toBe(200)
    expect(vaultRows()).toMatchObject([{ version: 3, bytes_total: 5 }])
  })
})
