import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { uint8ArrayToBase64 } from '@/lib/crypto'
import {
  decryptManifest,
  encryptManifest,
  saveManifest,
  type EncryptedManifest,
  type EncryptedManifestPayload,
  type SaveManifestApi
} from '@/lib/manifest'
import type { ManifestV1 } from '@/lib/types'

import { seedChromeStorage } from '../../helpers/chrome-storage'
import { makeKeystore } from '../../helpers/fixtures'
import { bookmark, collection, manifest, T0, tag } from '../../helpers/manifest'

/** Same version and If-Match rules as PUT /vault/manifest */
function fakeServer() {
  let stored: EncryptedManifest | null = null

  const put = ({
    body,
    headers
  }: {
    body: EncryptedManifestPayload
    headers?: Record<string, string>
  }) => {
    const version = stored?.version ?? 0
    if (
      body.version !== version + 1 ||
      (stored && headers?.['If-Match'] !== stored.etag)
    ) {
      throw createApiError(409, 'Version conflict')
    }
    stored = {
      ...body,
      vault_id: 'v',
      etag: `etag-${body.version}-${body.nonce}`,
      updated_at: 0
    }
    return stored
  }

  const api = {
    save: vi.fn<SaveManifestApi['save']>(async (payload) => put(payload)),
    fetch: vi.fn<SaveManifestApi['fetch']>(async () => stored!)
  }

  return {
    api,
    current: () => stored!,
    content: () => decryptManifest(stored!),
    /** Overwrite the vault, as another device or a restored backup would */
    set: async (next: ManifestV1, version: number) => {
      const body = await encryptManifest(next, version)
      stored = {
        ...body,
        vault_id: 'v',
        etag: `etag-${version}-${body.nonce}`,
        updated_at: 0
      }
      return { manifest: next, etag: stored.etag, serverVersion: version }
    }
  }
}

const ids = (list: { id: string }[] | undefined) => list?.map((x) => x.id)

describe('saveManifest', () => {
  const base = manifest({ items: [bookmark('a'), bookmark('b')] })

  beforeEach(() => {
    seedChromeStorage({
      [STORAGE_KEYS.KEYSTORE]: makeKeystore({
        mak: uint8ArrayToBase64(new Uint8Array(32).fill(7))
      })
    })
  })

  it('merges into what another device saved, and stores the result', async () => {
    const server = fakeServer()
    const device = await server.set(base, 1)
    await server.set(
      { ...base, items: [...base.items, bookmark('other')] },
      2
    )

    const result = await saveManifest(
      {
        ...device,
        manifest: {
          ...base,
          items: [bookmark('b')],
          collections: [collection('new')]
        },
        baseSnapshot: base
      },
      server.api
    )

    expect(result).toMatchObject({ version: 3, conflictResolved: true })
    expect(ids((await server.content()).items)).toEqual(['b', 'other'])
    expect(ids((await server.content()).collections)).toEqual(['new'])
    expect(result.manifest).toEqual(await server.content())
  })

  it('merges again when yet another save lands before the retry', async () => {
    const server = fakeServer()
    const device = await server.set(base, 1)
    await server.set({ ...base, items: [...base.items, bookmark('x')] }, 2)
    server.api.fetch.mockImplementationOnce(async () => {
      const seen = server.current()
      await server.set(
        { ...base, items: [...base.items, bookmark('x'), bookmark('y')] },
        3
      )
      return seen
    })

    await saveManifest(
      {
        ...device,
        manifest: { ...base, items: [bookmark('a')] },
        baseSnapshot: base
      },
      server.api
    )

    expect(server.current().version).toBe(4)
    expect(ids((await server.content()).items)).toEqual(['a', 'x', 'y'])
  })

  it('gives up with the conflict when other devices never stop saving', async () => {
    const server = fakeServer()
    const device = await server.set(base, 1)
    server.api.save.mockRejectedValue(createApiError(409, 'ETag mismatch'))

    await expect(
      saveManifest({ ...device, manifest: base, baseSnapshot: base }, server.api)
    ).rejects.toMatchObject({ status: 409 })
    expect(server.api.save.mock.calls.length).toBeLessThan(10)
  })

  it.each([
    ['still behind this device', 3],
    ['caught up with this device', 5]
  ])('deletes nothing when a restored backup is %s', async (_, version) => {
    const server = fakeServer()
    const device = await server.set(base, 5)
    await server.set(manifest({ items: [bookmark('a')] }), version)

    await saveManifest(
      {
        ...device,
        manifest: { ...base, items: [...base.items, bookmark('c')] },
        baseSnapshot: base
      },
      server.api
    )

    expect(ids((await server.content()).items)).toEqual(['a', 'b', 'c'])
  })

  it('keeps what the user just did after such a restore', async () => {
    const server = fakeServer()
    const before = manifest({
      tags: [tag('t')],
      items: [
        bookmark('a'),
        bookmark('b', { note: 'note', pinned: true, tags: ['t'] }),
        bookmark('c', { title: 'renamed', updated_at: T0 + 5 })
      ]
    })
    const device = await server.set(before, 5)
    await server.set({ ...before, items: [...before.items.slice(0, 2), bookmark('c')] }, 3)

    // Deletes "a", and clears everything on "b"
    const cleared = bookmark('b', { updated_at: T0 + 9 })
    await saveManifest(
      {
        ...device,
        manifest: { ...before, items: [cleared, before.items[2]] },
        baseSnapshot: before
      },
      server.api
    )

    const { items } = await server.content()
    expect(ids(items)).toEqual(['b', 'c'])
    expect(items[0]).toMatchObject({ note: '', tags: [] })
    expect(items[0].pinned).toBeFalsy()
    expect(items[1].title).toBe('renamed')
  })

  it('still knows about the restore when it has to merge again', async () => {
    const server = fakeServer()
    const device = await server.set(base, 2)
    const backup = manifest({ items: [bookmark('a')] })
    await server.set(backup, 1)
    server.api.fetch.mockImplementationOnce(async () => {
      const seen = server.current()
      await server.set(backup, 3)
      return seen
    })

    await saveManifest(
      { ...device, manifest: base, baseSnapshot: base },
      server.api
    )
    expect(ids((await server.content()).items)).toEqual(['a', 'b'])
  })

  it('applies a deletion when the stored data has no etag', async () => {
    const server = fakeServer()
    const device = await server.set(base, 4)

    await saveManifest(
      {
        ...device,
        etag: null,
        manifest: { ...base, items: [bookmark('a')] },
        baseSnapshot: base
      },
      server.api
    )
    expect(ids((await server.content()).items)).toEqual(['a'])
  })

  it('explains a 413, with and without a merge', async () => {
    for (const conflictFirst of [false, true]) {
      const server = fakeServer()
      const device = await server.set(base, 1)
      if (conflictFirst) {
        server.api.save.mockRejectedValueOnce(createApiError(409, 'conflict'))
      }
      // e.g. a proxy that answers with an HTML page: no usable message
      server.api.save.mockRejectedValueOnce(createApiError(413, 'Request failed'))

      const error = await saveManifest(
        { ...device, manifest: base, baseSnapshot: base },
        server.api
      ).catch((e) => e)

      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        status: 413,
        message: expect.stringContaining('vault is full')
      })
    }
  })
})
