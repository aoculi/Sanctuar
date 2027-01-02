import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getPinStoreKey, STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, deriveKeyFromPassword } from '@/lib/crypto'
import { decryptManifest } from '@/lib/manifest'
import { getPinStore } from '@/lib/storage'
import { unlock, unlockWithPin } from '@/lib/unlock'

import {
  closeBrowser,
  getChromeStorageSnapshot,
  getDiskSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makePinStore, makeSession } from '../../helpers/fixtures'
import { GOLDEN, GOLDEN_MANIFEST } from '../../helpers/golden-vault'

vi.unmock('hash-wasm')

// Real Argon2id at production cost (512 MiB): keep these few
const FULL_COST_TIMEOUT = 60_000

const aadContext = {
  userId: GOLDEN.userId,
  vaultId: GOLDEN.vaultId,
  wmkLabel: 'wmk_v1',
  manifestLabel: 'manifest_v1'
}

const openGoldenManifest = () =>
  decryptManifest({
    version: GOLDEN_MANIFEST.version,
    nonce: GOLDEN.manifestNonce,
    ciphertext: GOLDEN.manifestCiphertext
  })

async function unlockGolden(hkdfSalt: string | null) {
  return unlock({
    uek: await deriveKeyFromPassword(
      GOLDEN.password,
      base64ToUint8Array(GOLDEN.kdfSalt)
    ),
    userId: GOLDEN.userId,
    vaultId: GOLDEN.vaultId,
    wrappedMk: GOLDEN.wrappedMk,
    kdf: {
      algo: 'argon2id',
      salt: GOLDEN.kdfSalt,
      m: 524288,
      t: 3,
      p: 1,
      hkdf_salt: hkdfSalt
    }
  })
}

describe('vaults created by earlier versions stay readable', () => {
  beforeEach(() => {
    const server = new FakeAuthServer().install()
    server.addPasswordAccount('sam', { userId: GOLDEN.userId })
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({
        userId: GOLDEN.userId,
        token: server.addSession(GOLDEN.userId).token
      })
    })
  })

  it(
    'opens with the password',
    async () => {
      await unlockGolden(GOLDEN.hkdfSalt)

      expect(getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]).toEqual({
        mak: GOLDEN.mak,
        aadContext
      })
      expect(await openGoldenManifest()).toEqual(GOLDEN_MANIFEST)
    },
    FULL_COST_TIMEOUT
  )

  it(
    'derives the same key for an account without hkdf_salt',
    async () => {
      await unlockGolden(null)

      expect(getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]).toMatchObject({
        mak: GOLDEN.legacyMak
      })
    },
    FULL_COST_TIMEOUT
  )

  it(
    'opens with a PIN that was set up earlier, and replaces it',
    async () => {
      seedChromeStorage({
        [getPinStoreKey(GOLDEN.userId)]: makePinStore({
          pinHash: GOLDEN.pinHash,
          pinHashSalt: GOLDEN.pinHashSalt,
          pinKeySalt: GOLDEN.pinKeySalt,
          encryptedMak: GOLDEN.encryptedMak,
          userId: GOLDEN.userId,
          vaultId: GOLDEN.vaultId,
          aadContext
        })
      })

      await unlockWithPin(GOLDEN.pin)

      expect(getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]).toMatchObject({
        mak: GOLDEN.mak
      })
      expect(await openGoldenManifest()).toEqual(GOLDEN_MANIFEST)

      // What allowed trying PINs on a copy of the disk is gone
      await vi.waitFor(
        async () =>
          expect(await getPinStore(GOLDEN.userId)).toMatchObject({
            version: 2
          }),
        10_000
      )
      const disk = JSON.stringify(getDiskSnapshot())
      expect(disk).not.toContain(GOLDEN.pinHash)
      expect(disk).not.toContain(GOLDEN.encryptedMak)

      closeBrowser()
      await unlockWithPin(GOLDEN.pin)
      expect(await openGoldenManifest()).toEqual(GOLDEN_MANIFEST)
    },
    FULL_COST_TIMEOUT
  )
})
