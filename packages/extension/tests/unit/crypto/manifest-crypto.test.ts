import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createApiError } from '@/lib/api'
import { STORAGE_KEYS, constructAadManifest } from '@/lib/constants'
import {
  base64ToUint8Array,
  encryptAEAD,
  uint8ArrayToBase64
} from '@/lib/crypto'
import {
  KeysNotAvailableError,
  ManifestDecryptionError,
  decryptManifest,
  encryptManifest,
  saveManifest
} from '@/lib/manifest'
import type { KeystoreData } from '@/lib/unlock'

import {
  resetChromeStorage,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  makeManifestData,
  makeRealKeystore as makeSharedKeystore
} from '../../helpers/fixtures'
import { GOLDEN_MANIFEST } from '../../helpers/golden-vault'

// Unlike the shared fixtures, not the user id: a mix-up of both must fail
const makeRealKeystore = () => {
  const keystore = makeSharedKeystore()
  return {
    ...keystore,
    aadContext: { ...keystore.aadContext, vaultId: 'v_test_vault' }
  }
}

const useKeystore = (keystore: KeystoreData) =>
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: keystore })

beforeEach(() => useKeystore(makeRealKeystore()))

describe('manifest encryption', () => {
  it('round trips a manifest and labels it with the new version', async () => {
    const encrypted = await encryptManifest(GOLDEN_MANIFEST, 8)

    expect(encrypted.version).toBe(8)
    expect(await decryptManifest(encrypted)).toEqual(GOLDEN_MANIFEST)
  })

  it('refuses to work without keys', async () => {
    const encrypted = await encryptManifest(GOLDEN_MANIFEST, 8)
    resetChromeStorage()

    await expect(encryptManifest(GOLDEN_MANIFEST, 9)).rejects.toThrow(
      KeysNotAvailableError
    )
    await expect(decryptManifest(encrypted)).rejects.toThrow(
      KeysNotAvailableError
    )
  })

  it('cannot be read with the key, user or vault of someone else', async () => {
    const encrypted = await encryptManifest(GOLDEN_MANIFEST, 8)
    const own = makeRealKeystore()
    const { aadContext } = own

    for (const keystore of [
      { ...own, mak: btoa('x'.repeat(32)) },
      { ...own, aadContext: { ...aadContext, userId: 'someone-else' } },
      { ...own, aadContext: { ...aadContext, vaultId: 'another-vault' } }
    ]) {
      useKeystore(keystore)
      await expect(decryptManifest(encrypted)).rejects.toThrow(
        ManifestDecryptionError
      )
    }
  })

  it('refuses a manifest altered by the server', async () => {
    const encrypted = await encryptManifest(GOLDEN_MANIFEST, 8)
    const bytes = base64ToUint8Array(encrypted.ciphertext)
    bytes[10] ^= 1

    await expect(
      decryptManifest({ ...encrypted, ciphertext: uint8ArrayToBase64(bytes) })
    ).rejects.toThrow(ManifestDecryptionError)
  })

  it('fills in the lists that an old manifest does not have', async () => {
    const { mak, aadContext } = makeRealKeystore()
    const { nonce, ciphertext } = encryptAEAD(
      new TextEncoder().encode('{"items":[]}'),
      base64ToUint8Array(mak),
      new TextEncoder().encode(
        constructAadManifest(aadContext.userId, aadContext.vaultId)
      )
    )

    expect(
      await decryptManifest({
        version: 4,
        nonce: uint8ArrayToBase64(nonce),
        ciphertext: uint8ArrayToBase64(ciphertext)
      })
    ).toEqual({ version: 4, items: [], tags: [], collections: [] })
  })
})

// Merging after a conflict is tested with the merge itself, not here
describe('saveManifest without a merge', () => {
  const { manifest } = makeManifestData()
  const saved = { vault_id: 'v', version: 1, etag: 'etag-1', updated_at: 1 }

  it('sends If-Match for every version but the first', async () => {
    const api = { save: vi.fn().mockResolvedValue(saved), fetch: vi.fn() }

    await saveManifest({ manifest, etag: 'stale', serverVersion: 0 }, api)
    await saveManifest({ manifest, etag: 'etag-3', serverVersion: 3 }, api)

    expect(
      api.save.mock.calls.map(([p]) => [p.body.version, p.headers])
    ).toEqual([
      [1, {}],
      [4, { 'If-Match': 'etag-3' }]
    ])
  })

  it.each([
    ['a conflict it has no base to merge from', 409, undefined],
    ['any other error', 500, manifest]
  ])(
    'reports %s and overwrites nothing',
    async (_name, status, baseSnapshot) => {
      const error = createApiError(status, 'nope')
      const api = { save: vi.fn().mockRejectedValue(error), fetch: vi.fn() }

      await expect(
        saveManifest(
          { manifest, etag: 'etag-3', serverVersion: 3, baseSnapshot },
          api
        )
      ).rejects.toBe(error)

      expect(api.save).toHaveBeenCalledTimes(1)
      expect(api.fetch).not.toHaveBeenCalled()
    }
  )
})
