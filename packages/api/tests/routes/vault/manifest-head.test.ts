// HEAD /vault/manifest: how a device checks for changes without a download
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()

/** What the headers tell about the saved manifest */
async function head(token: string) {
  const { status, body, headers } = await api.request(
    'HEAD',
    '/vault/manifest',
    { token }
  )
  return {
    status,
    body,
    etag: headers.get('ETag'),
    version: headers.get('X-Vault-Version')
  }
}

// Without a session that works: protected-routes.test.ts
describe('HEAD /vault/manifest', () => {
  beforeEach(api.reset)

  it('tells the ETag and version of the last save, and nothing more', async () => {
    const { token } = await signUp(api)
    const first = (await saveManifest(api, token, manifestBody(1))).body
    expect(first.etag).toBeString()
    expect(await head(token)).toEqual({
      status: 200,
      body: '',
      etag: first.etag,
      version: '1'
    })

    const second = (await saveManifest(api, token, manifestBody(2), first.etag))
      .body
    expect(second.etag).not.toBe(first.etag)
    expect(await head(token)).toMatchObject({ etag: second.etag, version: '2' })
  })

  it('tells the same in every session of the account', async () => {
    const alice = await signUp(api)
    await saveManifest(api, alice.token, manifestBody(1))
    const otherSession = await signIn(api, alice)
    expect(await head(otherSession)).toEqual(await head(alice.token))
  })

  it('tells each account about its own vault', async () => {
    const alice = await signUp(api, 'alice')
    const bob = await signUp(api, 'bob')
    const ofAlice = await saveManifest(api, alice.token, manifestBody(1))
    expect(await head(bob.token)).toMatchObject({ status: 404, etag: null })

    const ofBob = await saveManifest(api, bob.token, manifestBody(1))
    expect((await head(alice.token)).etag).toBe(ofAlice.body.etag)
    expect((await head(bob.token)).etag).toBe(ofBob.body.etag)
  })
})
