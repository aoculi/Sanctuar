import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/lib/crypto'
import { getLockState } from '@/lib/lockState'
import {
  openMakWithPin,
  removePin,
  renewPin,
  setupPin,
  verifyPin
} from '@/lib/pin'
import { getPinStore, type PinStoreV2 } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { clearVaultStorage, lockVault } from '@/lib/vaultLock'

import {
  closeBrowser,
  getChromeStorageSnapshot,
  getDiskSnapshot,
  resetChromeStorage,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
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
const fail = () =>
  expect(unlockWithPin(WRONG_PIN)).rejects.toThrow('Invalid PIN')
const goOffline = () => (server.override = () => 'offline')
const pinPaths = () => server.paths().filter((path) => path.startsWith('/pin'))

let server: FakeAuthServer
beforeEach(() => {
  server = new FakeAuthServer().install()
  server.addPasswordAccount('sam', { userId: TEST_USER_ID })
  seedChromeStorage(
    unlockedVaultStorage(
      makeSession({
        createdAt: 1,
        token: server.addSession(TEST_USER_ID).token
      }),
      makeKeystore()
    )
  )
})

describe('PIN setup', () => {
  it('leaves nothing on disk that gives away the key, or the other half', async () => {
    const pinStore = await setup()

    expect(await getPinStore(TEST_USER_ID)).toEqual(pinStore)
    const onDisk = JSON.stringify(getDiskSnapshot())
    const { share, proof } = server.pins.get(pinStore.pinId)!
    for (const secret of [PIN, makeKeystore().mak, share, proof]) {
      expect(onDisk).not.toContain(secret)
    }
  })

  it('does not give the server what it needs to try PINs', async () => {
    const pinStore = await setup()

    for (const secret of [
      PIN,
      makeKeystore().mak,
      pinStore.salt,
      pinStore.encryptedMak,
      pinStore.sealedPinKey
    ]) {
      expect(server.received(secret)).toBe(false)
    }
  })

  it('uses fresh values each time and removes the earlier half', async () => {
    const first = await setup()
    const second = await setup()

    for (const field of [
      'pinId',
      'salt',
      'encryptedMak',
      'sealedPinKey'
    ] as const) {
      expect(second[field]).not.toBe(first[field])
    }
    await vi.waitFor(() =>
      expect([...server.pins.keys()]).toEqual([second.pinId])
    )
  })

  it('keeps the earlier PIN if the server cannot be reached', async () => {
    const before = await setup()
    goOffline()

    await expect(setup('111111')).rejects.toThrow('No connection')

    expect(await getPinStore(TEST_USER_ID)).toEqual(before)
  })

  it('keeps the earlier PIN if the answer to a new one gets lost', async () => {
    await setup()
    server.override = () => 'lost'
    await expect(setup('111111')).rejects.toThrow('No connection')
    server.override = () => undefined
    await lockVault()

    await unlockWithPin(PIN)
    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
  })

  it('ties the encrypted key to the user, the vault and the PIN', async () => {
    const pinStore = await setup()
    const altered = base64ToUint8Array(pinStore.encryptedMak)
    altered[30] ^= 1

    const attempts: [string, Partial<PinStoreV2>][] = [
      [WRONG_PIN, {}],
      [PIN, { userId: 'someone-else' }],
      [PIN, { vaultId: 'another-vault' }],
      [PIN, { encryptedMak: uint8ArrayToBase64(altered) }]
    ]
    for (const [pin, change] of attempts) {
      await expect(
        openMakWithPin(pin, { ...pinStore, ...change })
      ).rejects.toThrow('Invalid PIN')
    }
    expect(uint8ArrayToBase64(await openMakWithPin(PIN, pinStore))).toBe(
      makeKeystore().mak
    )
  })

  it('checks a PIN in an unlocked vault without the server', async () => {
    const pinStore = await setup()
    goOffline()

    expect(await verifyPin(PIN, pinStore)).toBe(true)
    expect(await verifyPin(WRONG_PIN, pinStore)).toBe(false)
  })

  it('removes both halves', async () => {
    await setup()
    await removePin(TEST_USER_ID)

    expect(await getPinStore(TEST_USER_ID)).toBeNull()
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
    await vi.waitFor(() => expect(server.pins.size).toBe(0))
  })
})

describe('PIN unlock', () => {
  beforeEach(async () => {
    await setup()
    await lockVault()
  })

  it('opens the vault after a browser restart and restarts the idle timer', async () => {
    closeBrowser()
    const before = Date.now()

    expect(await unlockWithPin(PIN)).toEqual({
      success: true,
      isFirstUnlock: false
    })

    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
    const session = stored(STORAGE_KEYS.SESSION) as { createdAt: number }
    expect(session.createdAt).toBeGreaterThanOrEqual(before)
  })

  it('works offline after an auto-lock', async () => {
    goOffline()
    await fail()
    await unlockWithPin(PIN)

    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
  })

  it('needs the server after a browser restart', async () => {
    closeBrowser()
    goOffline()

    await expect(unlockWithPin(PIN)).rejects.toThrow('No connection')

    // Not counted as a wrong PIN
    expect(await getLockState(TEST_USER_ID)).toMatchObject({
      failedPinAttempts: 0
    })
  })

  it('stays locked and counts the attempt after a wrong PIN', async () => {
    await fail()

    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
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

  it.each([
    ['online', () => {}],
    ['offline', goOffline]
  ])('gives up both halves after three mistakes %s', async (_name, prepare) => {
    prepare()
    await fail()
    await fail()
    await fail()

    expect(await getLockState(TEST_USER_ID)).toMatchObject({
      failedPinAttempts: 3,
      isHardLocked: true
    })
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
    await expect(unlockWithPin(PIN)).rejects.toThrow('Too many failed attempts')
    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
  })

  it('gives no extra attempts for going offline and back', async () => {
    goOffline()
    await fail()
    await fail()
    server.override = () => undefined
    await fail()

    await expect(unlockWithPin(PIN)).rejects.toThrow('Too many failed attempts')
  })

  it('does not bring the key back after a logout during the unlock', async () => {
    server.override = (path) => {
      if (path.endsWith('/unlock')) void clearVaultStorage()
      return undefined
    }
    await expect(unlockWithPin(PIN)).rejects.toThrow('No session found')

    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
  })

  it('counts on the server, whatever the disk says', async () => {
    const disk = getDiskSnapshot()
    for (let i = 0; i < 3; i++) {
      await fail()
      // A copied profile starts again each time
      resetChromeStorage()
      seedChromeStorage(disk)
    }
    await expect(unlockWithPin(PIN)).rejects.toThrow('Too many failed attempts')
    expect(server.pins.size).toBe(0)
  })

  it('does not give up the PIN for a 404 of something else', async () => {
    server.override = (path) =>
      path.startsWith('/pin')
        ? { status: 404, body: { error: 'Not found' } }
        : undefined
    await unlockWithPin(PIN).catch(() => {})
    server.override = () => undefined

    await unlockWithPin(PIN)
    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
  })

  it('works again, with the same PIN, after a password login', async () => {
    await fail()
    await fail()
    await fail()

    await renewPin(TEST_USER_ID, makeKeystore())
    closeBrowser()
    await unlockWithPin(PIN)

    expect(stored(STORAGE_KEYS.KEYSTORE)).toEqual(makeKeystore())
  })

  it('leaves no half in memory after a logout', async () => {
    await clearVaultStorage()
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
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
    expect(pinPaths()).toHaveLength(1)
  })
})
