import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  uint8ArrayToBase64
} from '@/lib/crypto'
import { getLockState } from '@/lib/lockState'
import { decryptMakWithPin, setupPin } from '@/lib/pin'
import { getPinStore, type PinStoreData } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  resetChromeStorage,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  TEST_USER_ID,
  makeRealKeystore,
  makeSession,
  unlockedVaultStorage
} from '../../helpers/fixtures'

const PIN = '493817'
const WRONG_PIN = '493818'
// Unlike the shared fixtures, not the user id: a mix-up of both must fail
const VAULT_ID = 'v_test_vault'

const makeKeystore = () => {
  const keystore = makeRealKeystore()
  return {
    ...keystore,
    aadContext: { ...keystore.aadContext, vaultId: VAULT_ID }
  }
}

const setup = (pin = PIN) =>
  setupPin(pin, makeKeystore(), TEST_USER_ID, VAULT_ID)
const stored = (key: string) => getChromeStorageSnapshot()[key]

describe('PIN setup', () => {
  it('saves nothing that gives away the PIN or the key', async () => {
    const pinStore = await setup()

    expect(await getPinStore(TEST_USER_ID)).toEqual(pinStore)
    const onDisk = JSON.stringify(getChromeStorageSnapshot())
    expect(onDisk).not.toContain(PIN)
    expect(onDisk).not.toContain(makeKeystore().mak)
  })

  it('does not store the key that protects the MAK as the PIN hash', async () => {
    // Both come from the same PIN: only different salts keep them apart
    const { pinHash, encryptedMak } = await setup()
    const sealed = base64ToUint8Array(encryptedMak)

    expect(() =>
      decryptAEAD(
        sealed.slice(24),
        sealed.slice(0, 24),
        base64ToUint8Array(pinHash),
        new TextEncoder().encode(`${TEST_USER_ID}|${VAULT_ID}|pin_mak_v1`)
      )
    ).toThrow('Decryption failed')
  })

  it('uses fresh salts each time', async () => {
    const first = await setup()
    const second = await setup()

    for (const field of [
      'pinHash',
      'pinHashSalt',
      'pinKeySalt',
      'encryptedMak'
    ] as const) {
      expect(second[field]).not.toBe(first[field])
    }
  })

  it('ties the encrypted key to the user, the vault and the PIN', async () => {
    const pinStore = await setup()
    const altered = base64ToUint8Array(pinStore.encryptedMak)
    altered[30] ^= 1

    const attempts: [string, Partial<PinStoreData>][] = [
      [WRONG_PIN, {}],
      [PIN, { userId: 'someone-else' }],
      [PIN, { vaultId: 'another-vault' }],
      [PIN, { encryptedMak: uint8ArrayToBase64(altered) }]
    ]
    for (const [pin, change] of attempts) {
      await expect(
        decryptMakWithPin(pin, { ...pinStore, ...change })
      ).rejects.toThrow('PIN verification failed')
    }
    expect(uint8ArrayToBase64(await decryptMakWithPin(PIN, pinStore))).toBe(
      makeKeystore().mak
    )
  })
})

describe('PIN unlock', () => {
  const fail = () =>
    expect(unlockWithPin(WRONG_PIN)).rejects.toThrow('Invalid PIN')

  beforeEach(async () => {
    seedChromeStorage(
      unlockedVaultStorage(makeSession({ createdAt: 1 }), makeKeystore())
    )
    await setup()
    await lockVault()
  })

  it('restores the key, reopens the vault and restarts the idle timer', async () => {
    const before = Date.now()

    expect(await unlockWithPin(PIN)).toEqual({
      success: true,
      isFirstUnlock: false
    })

    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
    expect(stored(STORAGE_KEYS.IS_SOFT_LOCKED)).toBe(false)
    const session = stored(STORAGE_KEYS.SESSION) as { createdAt: number }
    expect(session.createdAt).toBeGreaterThanOrEqual(before)
  })

  it('stays locked and counts the attempt after a wrong PIN', async () => {
    await fail()

    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
    expect(stored(STORAGE_KEYS.IS_SOFT_LOCKED)).toBe(true)
    expect(await getLockState(TEST_USER_ID)).toMatchObject({
      failedPinAttempts: 1,
      isHardLocked: false
    })
  })

  it('forgets earlier mistakes after a right PIN', async () => {
    await fail()
    await fail()
    await unlockWithPin(PIN)

    expect(await getLockState(TEST_USER_ID)).toMatchObject({
      failedPinAttempts: 0
    })
  })

  it('refuses even the right PIN after three mistakes', async () => {
    await fail()
    await fail()
    await fail()

    expect(await getLockState(TEST_USER_ID)).toMatchObject({
      failedPinAttempts: 3,
      isHardLocked: true
    })
    await expect(unlockWithPin(PIN)).rejects.toThrow('Too many failed attempts')
    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
  })

  it('needs a session and a PIN set up for that user', async () => {
    const pinStore = (await getPinStore(TEST_USER_ID))!
    resetChromeStorage()
    await expect(unlockWithPin(PIN)).rejects.toThrow('No session found')

    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({ userId: 'someone-else' }),
      [getPinStoreKey(TEST_USER_ID)]: pinStore
    })
    await expect(unlockWithPin(PIN)).rejects.toThrow('PIN not configured')
  })
})
