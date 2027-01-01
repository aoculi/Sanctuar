import { beforeEach, describe, expect, it, vi } from 'vitest'

import { STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/lib/crypto'
import { shrinkIcon } from '@/lib/icons'
import { encryptManifest } from '@/lib/manifest'
import {
  getManifestSize,
  getVaultFullness,
  MANIFEST_MAX_SIZE,
  shrinkIcons
} from '@/lib/vaultSize'

import { seedChromeStorage } from '../../helpers/chrome-storage'
import { makeKeystore } from '../../helpers/fixtures'
import { largeIcon, smallIcon, stubShrinkIcon } from '../../helpers/icons'
import { bookmark, manifest } from '../../helpers/manifest'

vi.mock('@/lib/icons', async (original) => ({
  ...(await original<typeof import('@/lib/icons')>()),
  shrinkIcon: vi.fn()
}))

/** A manifest of exactly `size` bytes once encrypted */
const ofSize = (size: number) => {
  const build = (note: string) => manifest({ items: [bookmark('a', { note })] })
  return build('x'.repeat(size - getManifestSize(build(''))))
}

describe('vault size', () => {
  it('measures what the API will receive', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.KEYSTORE]: makeKeystore({
        mak: uint8ArrayToBase64(new Uint8Array(32).fill(7))
      })
    })
    const m = manifest({ items: [bookmark('a', { title: 'héé 漢字 🎉' })] })
    const { ciphertext } = await encryptManifest(m, 1)
    expect(getManifestSize(m)).toBe(base64ToUint8Array(ciphertext).length)
  })

  it('reports nothing until the vault is getting full', () => {
    expect(getVaultFullness(ofSize(4_000_000))).toBeNull()
    expect(getVaultFullness(ofSize(4_500_000))).toBe(90)
  })

  it('reaches 100% at the limit, not before', () => {
    expect(getVaultFullness(ofSize(MANIFEST_MAX_SIZE - 1))).toBe(99)
    expect(getVaultFullness(ofSize(MANIFEST_MAX_SIZE))).toBe(100)
    expect(getVaultFullness(ofSize(MANIFEST_MAX_SIZE * 2))).toBe(100)
  })

  it('counts large icons as shrunk, since saving shrinks them', () => {
    const icons = (count: number, note = '') =>
      manifest({
        items: Array.from({ length: count }, (_, i) =>
          bookmark(`b${i}`, { note, picture: largeIcon(`${i}x`, 10_000) })
        )
      })
    expect(getManifestSize(icons(600))).toBeGreaterThan(MANIFEST_MAX_SIZE)
    expect(getVaultFullness(icons(600))).toBeNull()
    // Full of text as well: shrinking the icons will not be enough
    expect(getVaultFullness(icons(600, 'x'.repeat(8_000)))).toBe(100)
  })
})

describe('shrinkIcons', () => {
  beforeEach(stubShrinkIcon)

  const withIcons = (...pictures: string[]) =>
    manifest({
      items: pictures.map((picture, i) => bookmark(`b${i}`, { picture }))
    })
  const pictures = async (...list: string[]) =>
    (await shrinkIcons(withIcons(...list))).items.map((item) => item.picture)
  /** As many distinct icons of `length` as it says */
  const many = (count: number, length: number) =>
    Array.from({ length: count }, (_, i) => largeIcon(`n${i}x`, length))

  it('replaces large icons and changes nothing else', async () => {
    const icon = largeIcon('a')
    const before = withIcons(icon, 'https://a.example/i.png', '')
    const after = await shrinkIcons(before)

    expect(after.items[0]).toEqual({
      ...before.items[0],
      picture: smallIcon(icon)
    })
    expect(after.items.slice(1)).toEqual(before.items.slice(1))
    expect(before.items[0].picture).toBe(icon)
  })

  it('has nothing left to do the second time', async () => {
    const once = await shrinkIcons(withIcons(largeIcon('a')))
    expect(await shrinkIcons(once)).toBe(once)
    expect(shrinkIcon).toHaveBeenCalledTimes(1)
  })

  it('converts an icon that many bookmarks share only once', async () => {
    const icon = largeIcon('a')
    expect(await pictures(icon, icon)).toEqual([smallIcon(icon), smallIcon(icon)])
    expect(shrinkIcon).toHaveBeenCalledTimes(1)
  })

  it('converts the 200 largest icons per save', async () => {
    const result = await pictures(...many(150, 2_000), ...many(150, 3_000))
    const converted = result.map((p) => p.startsWith('data:image/webp'))
    expect(converted.filter(Boolean)).toHaveLength(200)
    expect(converted.slice(150)).not.toContain(false)
  })

  it('converts as many as it takes when the vault is over its limit', async () => {
    const full = withIcons(...many(600, 10_000))
    const result = await shrinkIcons(full)
    expect(getManifestSize(full)).toBeGreaterThan(MANIFEST_MAX_SIZE)
    expect(getManifestSize(result)).toBeLessThanOrEqual(MANIFEST_MAX_SIZE)

    const veryFull = await shrinkIcons(withIcons(...many(600, 20_000)))
    expect(vi.mocked(shrinkIcon).mock.calls.length).toBeGreaterThan(400)
    expect(getManifestSize(veryFull)).toBeLessThanOrEqual(MANIFEST_MAX_SIZE)
  })

  it('keeps icons it cannot read while the vault fits', async () => {
    const broken = largeIcon('broken', 100_000)
    expect(await pictures(broken)).toEqual([broken])
  })

  it('drops them, but not their bookmarks, when it would not fit', async () => {
    const huge = largeIcon('broken1', 4_900_000)
    const other = largeIcon('broken2', 200_000)
    expect(await pictures(other, huge)).toEqual([other, ''])
  })

  it('keeps an icon with dark mode colors unless the vault is full', async () => {
    const adaptive = `data:image/svg+xml,<style>@media (prefers-color-scheme:dark){}</style>${'A'.repeat(2_000)}`
    expect(await pictures(adaptive)).toEqual([adaptive])

    const text = manifest({
      items: [
        bookmark('a', { picture: adaptive }),
        bookmark('b', { note: 'x'.repeat(MANIFEST_MAX_SIZE - 1_000) })
      ]
    })
    const result = await shrinkIcons(text)
    expect(result.items[0].picture).toBe(smallIcon(adaptive))
    expect(getManifestSize(result)).toBeLessThanOrEqual(MANIFEST_MAX_SIZE)
  })
})
