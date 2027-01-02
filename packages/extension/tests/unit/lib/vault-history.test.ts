import { beforeEach, describe, expect, it } from 'vitest'

import type { StoredManifestData } from '@/components/hooks/providers/useManifestProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { ManifestDecryptionError, UnreadableVaultError } from '@/lib/manifest'
import type { ManifestV1 } from '@/lib/types'
import {
  inspectVersion,
  NothingToRestoreError,
  previewRestore,
  restoreVersion,
  VaultChangedError
} from '@/lib/vaultHistory'

import { seedChromeStorage } from '../../helpers/chrome-storage'
import { FakeVault } from '../../helpers/fake-vault'
import { makeRealKeystore } from '../../helpers/fixtures'
import { bookmark, collection, manifest, T0, tag } from '../../helpers/manifest'

const withItems = (...ids: string[]) =>
  manifest({ items: ids.map((id) => bookmark(id)) })
const idsOf = ({ items }: ManifestV1) => items.map(({ id }) => id).sort()

let server: FakeVault
const content = async () => idsOf((await server.open()).manifest)
const restore = (
  version: number | 'latest',
  local: StoredManifestData | null = null
) => restoreVersion(version, local, server.api)

beforeEach(() => {
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: makeRealKeystore() })
  server = new FakeVault()
})

describe('restoring a version', () => {
  it('saves it as a new one, so that it can be undone', async () => {
    const full = manifest({
      items: [bookmark('a', { tags: ['t'], collectionId: 'c' }), bookmark('b')],
      tags: [tag('t')],
      collections: [collection('c')]
    })
    await server.set(full)
    const device = await server.set(
      manifest({ items: [bookmark('b', { title: 'new', updated_at: T0 + 9 })] })
    )

    const restored = await restore(1, device)
    expect(restored.version).toBe(3)
    expect(restored.manifest).toMatchObject(full)
    expect((await server.open()).manifest).toMatchObject(full)

    await restore(2, await server.open())
    expect(server.current.version).toBe(4)
    expect((await server.open()).manifest).toEqual(device.manifest)
  })

  it('is exactly that version, also from a page that is behind', async () => {
    const page = await server.set(withItems('a'))
    await server.set(withItems('a', 'b', 'c'))
    await restore(1, page)
    expect(await content()).toEqual(['a'])
  })

  it('brings back the trash of that version too', async () => {
    const trashed = (id: string) => ({
      ...bookmark(id),
      deleted_at: Date.now()
    })
    await server.set({ ...withItems('a', 'b'), trash: [trashed('c')] })
    const device = await server.set({
      ...withItems('c'),
      trash: [trashed('b'), trashed('d')]
    })

    await restore(1, device)
    const { manifest: restored } = await server.open()
    expect(idsOf(restored)).toEqual(['a', 'b'])
    expect(restored.trash?.map(({ id }) => id)).toEqual(['c'])

    await restore(2, await server.open())
    expect((await server.open()).manifest).toEqual(device.manifest)
  })

  it('merges what another device saves at that moment', async () => {
    await server.set(withItems('a', 'b'))
    const device = await server.set(withItems('b'))
    server.api.save.mockImplementationOnce(async (payload) => {
      await server.save(device, { items: [bookmark('b'), bookmark('new')] })
      return server.api.save(payload)
    })

    await restore(1, device)
    expect(await content()).toEqual(['a', 'b', 'new'])
  })

  it('is not undone by another device with changes that are not saved yet', async () => {
    await server.set(withItems('a', 'b'))
    const device = await server.set(withItems('b'))
    await restore(1, device)

    await server.save(device, { items: [bookmark('b'), bookmark('new')] })
    expect(await content()).toEqual(['a', 'b', 'new'])
  })

  it('first saves what this device has if the server went back to a backup', async () => {
    await server.set(withItems('old'))
    await server.set(withItems('a'))
    const device = await server.set(withItems('a', 'newer'))
    server.rollBack(2)

    await restore(1, device)
    expect(await content()).toEqual(['old'])
    await restore(server.current.version - 1, await server.open())
    expect(await content()).toEqual(['a', 'newer'])
  })

  it('changes nothing if the version does not open or is gone', async () => {
    await server.set(withItems('a'))
    server.overwrite()
    const device = await server.set(withItems('a', 'b'))
    server.pruned.add(1)

    await expect(restore(2, device)).rejects.toThrow(ManifestDecryptionError)
    await expect(restore(1, device)).rejects.toMatchObject({ status: 404 })
    expect(server.current.version).toBe(3)
  })
})

describe('a vault that was overwritten with a stolen session', () => {
  it('comes back from the latest version that opens, without a copy here', async () => {
    await server.set(withItems('a'))
    await server.set(withItems('a', 'b'))
    server.overwrite(200)

    await restore('latest')
    expect(await content()).toEqual(['a', 'b'])
    expect(server.current.version).toBe(203)
  })

  it('comes back from the copy on this device if that is the newest', async () => {
    await server.set(withItems('a'))
    const device = await server.set(withItems('a', 'b'))
    server.overwrite(20)
    server.pruned.add(2)

    await restore('latest', device)
    expect(await content()).toEqual(['a', 'b'])
  })

  it('does not lose what other devices saved after this copy', async () => {
    const device = await server.set(withItems('a'))
    await server.set(withItems('a', 'b'))
    server.overwrite()
    await restore('latest', device)
    expect(await content()).toEqual(['a', 'b'])
  })

  it('cannot be saved to, and says so', async () => {
    const device = await server.set(withItems('a'))
    server.overwrite()
    await expect(
      server.save(device, { items: [bookmark('b')] })
    ).rejects.toThrow(UnreadableVaultError)
  })

  it('gets back what only another device still has', async () => {
    await server.set(withItems('a'))
    const other = await server.set(withItems('a', 'b'))
    server.overwrite(20)
    server.pruned.add(2)
    await restore('latest')
    expect(await content()).toEqual(['a'])

    // Also after more saves, and after going back to another version
    await server.save(await server.open(), {
      items: [bookmark('a'), bookmark('c')]
    })
    await restore(1, await server.open())
    await server.save(other, { tags: [tag('t')] })
    expect(await content()).toEqual(['a', 'b'])
  })

  describe('more than once', () => {
    /** "b" is only on this device, which is offline during the first repair */
    async function repairWithout(): Promise<StoredManifestData> {
      await server.set(withItems('a'))
      const device = await server.set(withItems('a', 'b'))
      server.overwrite()
      server.pruned.add(2)
      await restore('latest')
      return device
    }

    it('still gets back what only another device has', async () => {
      const device = await repairWithout()
      server.overwrite()
      await restore('latest')
      await server.save(device, { tags: [tag('t')] })
      expect(await content()).toEqual(['a', 'b'])
    })

    it('merges the copy of that device when it does the repair', async () => {
      const device = await repairWithout()
      await server.save(await server.open(), {
        items: [bookmark('a'), bookmark('c')]
      })
      server.overwrite()
      await restore('latest', device)
      expect(await content()).toEqual(['a', 'b', 'c'])
    })
  })

  it.each([1, 3])(
    'merges the copy on this device if the server also went back to a backup (%i saves)',
    async (saves) => {
      await server.set(withItems('a'))
      await server.set(withItems('a', 'x'))
      const device = await server.set(withItems('a', 'x', 'newer'))
      server.rollBack(1)
      let other = await server.open()
      for (let i = 0; i < saves; i++) {
        other = await server.set(withItems('a', `other ${i}`))
      }
      server.overwrite()

      await restore('latest', device)
      await server.save(other, { tags: [tag('t')] })
      expect(await content()).toEqual(['a', 'newer', `other ${saves - 1}`, 'x'])
    }
  )

  it('first saves the copy on this device when going further back', async () => {
    await server.set(withItems('a'))
    const device = await server.set(withItems('a', 'b'))
    server.overwrite()
    server.pruned.add(2)

    await restore(1, device)
    expect(await content()).toEqual(['a'])
    await restore(server.current.version - 1, await server.open())
    expect(await content()).toEqual(['a', 'b'])
  })

  it('can be repaired while it is still being overwritten', async () => {
    await server.set(withItems('a'))
    server.overwrite()
    for (let i = 0; i < 3; i++) {
      server.api.save.mockImplementationOnce(async (payload) => {
        server.overwrite()
        return server.api.save(payload)
      })
    }
    await restore('latest')
    expect(await content()).toEqual(['a'])
  })

  it('is left alone if another device repaired it', async () => {
    const other = await server.set(withItems('a', 'b'))
    server.overwrite()
    server.api.save.mockImplementationOnce(async (payload) => {
      await restore('latest', other)
      return server.api.save(payload)
    })
    await expect(restore('latest')).rejects.toThrow(VaultChangedError)
    await expect(restore('latest', other)).rejects.toThrow(VaultChangedError)
    expect(server.current.version).toBe(3)
    expect(await content()).toEqual(['a', 'b'])
  })

  it('needs a copy on this device if the server keeps no history', async () => {
    const device = await server.set(withItems('a'))
    server.overwrite()
    server.keepsHistory = false
    await expect(restore('latest')).rejects.toThrow(NothingToRestoreError)
    await restore('latest', device)
    expect(await content()).toEqual(['a'])
  })
})

describe('saving to a server that went back to a backup', () => {
  /** This device has version 3; the backup is from version 1 */
  async function goBack() {
    await server.set(withItems('a', 'deleted'))
    await server.set(withItems('a'))
    const device = await server.set(withItems('a', 'newer'))
    server.rollBack(1)
    return device
  }

  it.each([1, 2, 3, 4])(
    'keeps what only this device has after %i saves of others',
    async (saves) => {
      const device = await goBack()
      for (let i = 1; i <= saves; i++) {
        const { manifest } = await server.open()
        await server.set({
          ...manifest,
          items: [...manifest.items, bookmark(`other ${i}`)]
        })
      }
      await server.save(device, { tags: [tag('t')] })
      expect(await content()).toEqual(
        expect.arrayContaining(['a', 'newer', `other ${saves}`])
      )
    }
  )

  it('still takes deletions of others for what they are', async () => {
    const device = await server.set(withItems('a', 'b'))
    for (let i = 0; i < 5; i++) await server.set(withItems('a'))
    // Too old to restore, but its ETag is still known
    server.pruned.add(1)
    await server.save(device, { tags: [tag('t')] })
    expect(await content()).toEqual(['a'])

    // Or not known at all, on a server that keeps no records
    server.keepsHistory = false
    await server.save(device, { tags: [tag('t2')] })
    expect(await content()).toEqual(['a'])
  })
})

it('shows what restoring a version would do to what the server has now', async () => {
  await server.set(
    manifest({
      items: [bookmark('b'), bookmark('c'), bookmark('d')],
      tags: [tag('t')]
    })
  )
  await server.set(withItems('a', 'b'))
  const contents = { bookmarks: 3, collections: 0, tags: 1 }
  expect(await inspectVersion(1, server.api)).toEqual(contents)
  expect(await previewRestore(1, server.api)).toEqual({
    contents,
    changes: { added: 2, removed: 1 }
  })
  server.overwrite()
  expect(await previewRestore(1, server.api)).toEqual({
    contents,
    changes: null
  })
})
