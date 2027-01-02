// PUT /vault/manifest: concurrent and interrupted saves
import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'
import { addPasswordAccount } from '../../helpers/auth'
import { testUsers } from '../../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'
import { generateHeaders } from '../../helpers/utils'

const { db, sqlite } = createTestDatabase()

mock.module('../../../src/database/db', () => ({ db }))

const authRoutes = (await import('../../../src/routes/auth.routes')).default
const { getVaultMetadata, upsertManifest } =
  await import('../../../src/services/vault.service')
const vaultRoutes = (await import('../../../src/routes/vault.routes')).default
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')

describe('PUT /vault/manifest, concurrent and interrupted saves', () => {
  const app = new Hono().route('/auth', authRoutes).route('/vault', vaultRoutes)
  const client = testClient(app) as any
  let token: string
  let userId: string

  const put = (version: number, content: string, etag?: string) =>
    client.vault.manifest.$put(
      {
        json: input(version, content)
      },
      generateHeaders(token, etag ? { 'If-Match': etag } : undefined)
    ) as Promise<Response>

  const savedContent = async () => {
    const res = await client.vault.manifest.$get({}, generateHeaders(token))
    const data = (await res.json()) as { ciphertext: string }
    return Buffer.from(data.ciphertext, 'base64').toString()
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
    clearDatabase(sqlite)
    clearRateLimits()
    await addPasswordAccount(sqlite, testUsers.alice)
    const login = await client.auth.login.$post({ json: testUsers.alice })
    const data: any = await login.json()
    token = data.token
    userId = data.user_id
  })

  const input = (version: number, content: string) => ({
    version,
    nonce: Buffer.alloc(24, 1).toString('base64'),
    ciphertext: Buffer.from(content).toString('base64')
  })

  // These call the service directly. Over HTTP in a single process, requests
  // happen not to overlap inside it, which is luck rather than a guarantee.
  it('accepts only one of two saves made from the same version', async () => {
    const first = await upsertManifest(userId, input(1, 'base'))

    const contents = ['from device A', 'from device B']
    const results = await Promise.allSettled(
      contents.map((content) =>
        upsertManifest(userId, input(2, content), first.output.etag)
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
      upsertManifest(userId, input(1, 'A')),
      upsertManifest(userId, input(1, 'B'))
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
    const first: any = await (await put(1, 'base')).json()
    sqlite.run(
      `CREATE TRIGGER fail_vault_update BEFORE UPDATE ON vaults
       BEGIN SELECT RAISE(ABORT, 'simulated crash'); END`
    )
    expect((await put(2, 'half saved', first.etag)).status).toBe(500)
    sqlite.run('DROP TRIGGER fail_vault_update')

    expect(await savedContent()).toBe('base')
    expect((await put(2, 'retry', first.etag)).status).toBe(200)
  })

  // Left behind by a save interrupted before both rows were written together
  it('accepts the next save when the vault row is one version behind', async () => {
    const first: any = await (await put(1, 'base')).json()
    const second: any = await (await put(2, 'second', first.etag)).json()
    sqlite.run('UPDATE vaults SET version = 1')

    expect((await put(3, 'third', second.etag)).status).toBe(200)
    expect(vaultRows()).toMatchObject([{ version: 3, bytes_total: 5 }])
  })
})
