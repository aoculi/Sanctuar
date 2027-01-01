import { describe, expect, it } from 'vitest'

import { STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/lib/crypto'
import { encryptManifest } from '@/lib/manifest'
import {
  getManifestSize,
  getVaultFullness,
  MANIFEST_MAX_SIZE
} from '@/lib/vaultSize'

import { seedChromeStorage } from '../../helpers/chrome-storage'
import { makeKeystore } from '../../helpers/fixtures'
import { bookmark, manifest } from '../../helpers/manifest'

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
})
