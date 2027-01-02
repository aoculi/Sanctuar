import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/lib/crypto'
import { UnconfirmedSaveError } from '@/lib/errors'
import {
  decryptManifest,
  encryptManifest,
  saveManifest,
  type EncryptedManifest,
  type EncryptedManifestPayload,
  type SaveManifestApi
} from '@/lib/manifest'
import type { ManifestV1 } from '@/lib/types'
import { getManifestSize, MANIFEST_MAX_SIZE } from '@/lib/vaultSize'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { makeKeystore } from '../../helpers/fixtures'
import { largeIcon, smallIcon, stubShrinkIcon } from '../../helpers/icons'
import { bookmark, collection, manifest, T0, tag } from '../../helpers/manifest'

vi.mock('@/lib/icons', async (original) => ({
  ...(await original<typeof import('@/lib/icons')>()),
  shrinkIcon: vi.fn()
}))

/** Same size limit, version and If-Match rules as PUT /vault/manifest */
function fakeServer() {
  let stored: EncryptedManifest | null = null

  const put = ({
    body,
    headers
  }: {
    body: EncryptedManifestPayload
    headers?: Record<string, string>
  }) => {
    if (base64ToUint8Array(body.ciphertext).length > MANIFEST_MAX_SIZE) {
      throw createApiError(413, 'Manifest exceeds maximum size')
    }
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
    stubShrinkIcon()
    seedChromeStorage({
      [STORAGE_KEYS.KEYSTORE]: makeKeystore({
        mak: uint8ArrayToBase64(new Uint8Array(32).fill(7))
      })
    })
  })

  it('merges into what another device saved, and stores the result', async () => {
    const server = fakeServer()
    const device = await server.set(base, 1)
    await server.set({ ...base, items: [...base.items, bookmark('other')] }, 2)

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
      saveManifest(
        { ...device, manifest: base, baseSnapshot: base },
        server.api
      )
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
    await server.set(
      { ...before, items: [...before.items.slice(0, 2), bookmark('c')] },
      3
    )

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
      server.api.save.mockRejectedValueOnce(
        createApiError(413, 'Request failed')
      )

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

  it('cleans up the trash only after the merge', async () => {
    const server = fakeServer()
    const expired = (id: string) => ({ ...bookmark(id), deleted_at: T0 })
    const before = { ...base, trash: [expired('x'), expired('y')] }
    const device = await server.set(before, 1)
    // Another device restored one of them
    await server.set(
      { ...base, items: [...base.items, bookmark('x')], trash: [expired('y')] },
      2
    )

    const { manifest: saved } = await saveManifest(
      { ...device, manifest: before, baseSnapshot: before },
      server.api
    )
    expect(ids(saved.items)).toEqual(['a', 'b', 'x'])
    expect(saved.trash).toBeUndefined()
    expect(await server.content()).toEqual(saved)
  })

  describe('when no answer comes', () => {
    const lost = () =>
      createApiError(-1, 'Network connection failed', 'NETWORK_ERROR_FAILED')
    const withNew = { ...base, items: [...base.items, bookmark('new')] }
    const pending = () => getChromeStorageSnapshot()[STORAGE_KEYS.PENDING_SAVE]

    /** The save arrives, but its answer does not */
    const loseAnswer = (
      server: ReturnType<typeof fakeServer>,
      error = lost()
    ) => {
      const put = server.api.save.getMockImplementation()!
      server.api.save.mockImplementationOnce(async (payload) => {
        await put(payload)
        throw error
      })
    }

    it.each([
      ['no connection', lost()],
      ['a gateway error', createApiError(504, 'Gateway timeout')]
    ])('knows that it was saved all the same (%s)', async (_, error) => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      loseAnswer(server, error)
      const result = await saveManifest(
        { ...device, manifest: withNew, baseSnapshot: base },
        server.api
      )
      expect(result).toMatchObject({ version: 2, etag: server.current().etag })
      expect(result).not.toHaveProperty('ciphertext')
      expect(server.api.save).toHaveBeenCalledTimes(1)
      expect(ids((await server.content()).items)).toEqual(['a', 'b', 'new'])
    })

    it('takes an answer that is not from the server for none', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      server.api.save.mockResolvedValueOnce('<html>Sign in</html>' as never)
      const result = await saveManifest(
        { ...device, manifest: withNew, baseSnapshot: base },
        server.api
      )
      expect(result.version).toBe(2)
      expect(server.api.save).toHaveBeenCalledTimes(2)
    })

    it('sends the same again if it never arrived', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      server.api.save.mockRejectedValueOnce(lost())
      await saveManifest(
        { ...device, manifest: withNew, baseSnapshot: base },
        server.api
      )
      const [first, second] = server.api.save.mock.calls
      expect(second).toEqual(first)
      expect(server.current().version).toBe(2)
    })

    it('saves once if the first one arrives just before the second', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      const put = server.api.save.getMockImplementation()!
      let late: Parameters<typeof put>[0]
      server.api.save
        .mockImplementationOnce(async (payload) => {
          late = payload
          throw lost()
        })
        .mockImplementationOnce(async (payload) => {
          await put(late)
          return put(payload)
        })
      await saveManifest(
        { ...device, manifest: withNew, baseSnapshot: base },
        server.api
      )
      expect(ids((await server.content()).items)).toEqual(['a', 'b', 'new'])
    })

    it.each([true, false])(
      'merges with what another device saved since (arrived: %s)',
      async (hasArrived) => {
        const server = fakeServer()
        const device = await server.set(base, 1)
        server.api.save.mockImplementationOnce(async () => {
          const before = hasArrived ? withNew : base
          await server.set(
            { ...before, items: [...before.items, bookmark('other')] },
            hasArrived ? 3 : 2
          )
          throw lost()
        })
        await saveManifest(
          { ...device, manifest: withNew, baseSnapshot: base },
          server.api
        )
        expect(ids((await server.content()).items)?.sort()).toEqual([
          'a',
          'b',
          'new',
          'other'
        ])
      }
    )

    it('never says that it failed if it cannot find out', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      loseAnswer(server)
      server.api.fetch.mockRejectedValueOnce(lost())
      await expect(
        saveManifest(
          { ...device, manifest: withNew, baseSnapshot: base },
          server.api
        )
      ).rejects.toThrow(UnconfirmedSaveError)
      expect(pending()).toMatchObject({
        version: 2,
        nonce: server.current().nonce
      })
    })

    it('nor if it does not get through twice', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      server.api.save.mockRejectedValue(lost())
      await expect(
        saveManifest(
          { ...device, manifest: withNew, baseSnapshot: base },
          server.api
        )
      ).rejects.toThrow(UnconfirmedSaveError)
      expect(server.api.save).toHaveBeenCalledTimes(2)
    })

    it('keeps nothing to find out after a refusal', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      server.api.save.mockRejectedValueOnce(createApiError(400, 'No'))
      await expect(
        saveManifest(
          { ...device, manifest: withNew, baseSnapshot: base },
          server.api
        )
      ).rejects.toMatchObject({ status: 400 })
      expect(pending()).toBeUndefined()
    })

    it('leaves it to a caller that has nothing to merge with', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      server.api.save.mockImplementationOnce(async () => {
        await server.set(base, 2)
        throw lost()
      })
      await expect(
        saveManifest({ ...device, manifest: withNew }, server.api)
      ).rejects.toMatchObject({ status: 409 })
    })

    it('works for the first version', async () => {
      const server = fakeServer()
      server.api.save.mockRejectedValueOnce(lost())
      server.api.fetch.mockRejectedValueOnce(createApiError(404, 'None'))
      const result = await saveManifest(
        { manifest: base, etag: null, serverVersion: 0, baseSnapshot: base },
        server.api
      )
      expect(result.version).toBe(1)
    })
  })

  describe('with large icons', () => {
    const icon = largeIcon('a')
    const withIcon = manifest({
      items: [bookmark('a', { picture: icon }), bookmark('b')]
    })

    it('stores and returns small copies', async () => {
      const server = fakeServer()
      const device = await server.set(withIcon, 1)

      const result = await saveManifest(
        { ...device, baseSnapshot: withIcon },
        server.api
      )

      const { items } = await server.content()
      expect(items[0]).toMatchObject({
        picture: smallIcon(icon),
        updated_at: T0
      })
      expect(result.manifest).toEqual(await server.content())
    })

    it('can save again when the vault was over its limit', async () => {
      const server = fakeServer()
      const full = manifest({
        items: Array.from({ length: 600 }, (_, i) =>
          bookmark(`b${i}`, { picture: largeIcon(`n${i}x`, 10_000) })
        )
      })
      expect(getManifestSize(full)).toBeGreaterThan(MANIFEST_MAX_SIZE)
      const device = await server.set(full, 1)

      await saveManifest(
        {
          ...device,
          manifest: { ...full, items: [...full.items, bookmark('new')] },
          baseSnapshot: full
        },
        server.api
      )
      expect((await server.content()).items).toHaveLength(601)
    })

    it('can save a page whose own icon is larger than the vault', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      for (const name of ['readable', 'broken']) {
        const picture = largeIcon(name, MANIFEST_MAX_SIZE + 1)
        await saveManifest(
          {
            ...device,
            etag: server.current().etag,
            serverVersion: server.current().version,
            manifest: { ...base, items: [bookmark(name, { picture })] }
          },
          server.api
        )
        expect(ids((await server.content()).items)).toEqual([name])
      }
    })

    it('saves icons that cannot be converted as they are', async () => {
      const server = fakeServer()
      const broken = bookmark('x', { picture: largeIcon('broken') })
      const device = await server.set(base, 1)
      await saveManifest(
        { ...device, manifest: { ...base, items: [broken] } },
        server.api
      )
      expect((await server.content()).items).toEqual([broken])
    })

    it('does not bring back a bookmark that another device deleted', async () => {
      const server = fakeServer()
      const device = await server.set(withIcon, 1)
      await server.set({ ...withIcon, items: [bookmark('b')] }, 2)

      await saveManifest({ ...device, baseSnapshot: withIcon }, server.api)
      expect(ids((await server.content()).items)).toEqual(['b'])
    })

    it('deletes a bookmark whose icon another device converted', async () => {
      const server = fakeServer()
      const device = await server.set(withIcon, 1)
      const other = await saveManifest(
        { ...device, baseSnapshot: withIcon },
        server.api
      )
      expect(other.manifest.items[0].picture).toBe(smallIcon(icon))

      await saveManifest(
        {
          ...device,
          manifest: { ...withIcon, items: [bookmark('b')] },
          baseSnapshot: withIcon
        },
        server.api
      )
      expect(ids((await server.content()).items)).toEqual(['b'])
    })

    it('leaves a new icon from another device alone, whoever edited last', async () => {
      const server = fakeServer()
      const device = await server.set(withIcon, 1)
      const chosen = 'https://a.example/new.png'
      await server.set(
        {
          ...withIcon,
          items: [
            bookmark('a', { picture: chosen, updated_at: T0 + 1 }),
            bookmark('b')
          ]
        },
        2
      )

      const edited = { picture: icon, title: 'x', updated_at: T0 + 2 }
      await saveManifest(
        {
          ...device,
          manifest: {
            ...withIcon,
            items: [bookmark('a', edited), bookmark('b')]
          },
          baseSnapshot: withIcon
        },
        server.api
      )
      const { items } = await server.content()
      expect(items[0]).toMatchObject({ picture: chosen, title: 'x' })
    })

    it('shrinks what the merge brings in, when that would not fit', async () => {
      const server = fakeServer()
      const device = await server.set(base, 1)
      const nearlyFull = Array.from({ length: 480 }, (_, i) =>
        bookmark(`r${i}`, { picture: largeIcon(`r${i}x`, 10_000) })
      )
      await server.set({ ...base, items: [...base.items, ...nearlyFull] }, 2)

      const note = 'x'.repeat(200_000)
      const result = await saveManifest(
        {
          ...device,
          manifest: {
            ...base,
            items: [...base.items, bookmark('c', { note })]
          },
          baseSnapshot: base
        },
        server.api
      )
      expect(result.conflictResolved).toBe(true)
      expect((await server.content()).items).toHaveLength(483)
    })
  })
})
