import { describe, expect, it } from 'vitest'
import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import { calculateUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { lockIfIdle, recordActivity } from '@/lib/idleLock'
import { clearLegacyItems } from '@/lib/storage'
import { storeVaultKey } from '@/lib/vaultLock'
import {
  closeBrowser,
  getChromeStorageSnapshot,
  getDiskSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  TEST_USER_ID,
  makeKeystore,
  makeManifestData,
  makePinStore,
  makeSession,
  unlockedVaultStorage
} from '../../helpers/fixtures'

describe('calculateUnlockState', () => {
  it('returns not-authenticated without session', async () => {
    const result = await calculateUnlockState(false, makeSession())
    expect(result).toEqual({
      state: 'not-authenticated',
      canUnlockWithPin: false
    })
  })

  it('returns unlocked when keystore is present', async () => {
    const session = makeSession()
    seedChromeStorage(unlockedVaultStorage(session, makeKeystore()))

    const result = await calculateUnlockState(true, session)
    expect(result.state).toBe('unlocked')
    expect(result.canUnlockWithPin).toBe(false)
  })

  it('returns locked with PIN when keystore is missing but pin_store exists', async () => {
    const session = makeSession()
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: session,
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })

    const result = await calculateUnlockState(true, session)
    expect(result).toEqual({ state: 'locked', canUnlockWithPin: true })
  })

  it('returns locked after the browser was closed', async () => {
    const session = makeSession()
    seedChromeStorage(unlockedVaultStorage(session, makeKeystore()))
    closeBrowser()

    const result = await calculateUnlockState(true, session)
    expect(result).toEqual({ state: 'locked', canUnlockWithPin: false })
  })
})

const MINUTE = 60 * 1000

describe('auto-lock', () => {
  const isOpen = () =>
    getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE] !== undefined

  const open = (idleMinutes: number, autoLockTimeout = '20min', pin = false) =>
    seedChromeStorage({
      ...unlockedVaultStorage(makeSession(), makeKeystore()),
      [STORAGE_KEYS.LAST_ACTIVITY]: Date.now() - idleMinutes * MINUTE,
      [`settings:${TEST_USER_ID}`]: { autoLockTimeout, useCodePin: pin },
      ...(pin && { [getPinStoreKey(TEST_USER_ID)]: makePinStore() })
    })

  it.each([
    ['with a PIN', true],
    ['without a PIN', false]
  ])(
    'locks after the timeout %s, and keeps the session',
    async (_name, pin) => {
      open(25, '20min', pin)
      expect(await lockIfIdle()).toBe(false)
      expect(isOpen()).toBe(false)
      expect(getChromeStorageSnapshot()[STORAGE_KEYS.SESSION]).toBeDefined()
    }
  )

  it('does not lock before the timeout', async () => {
    open(15)
    expect(await lockIfIdle()).toBe(true)
    expect(isOpen()).toBe(true)
  })

  it('uses the chosen timeout', async () => {
    open(25, '1h')
    await lockIfIdle()
    expect(isOpen()).toBe(true)
    open(2, '1min')
    await lockIfIdle()
    expect(isOpen()).toBe(false)
  })

  it("takes the 'never' of earlier versions for the default", async () => {
    open(15, 'never')
    await lockIfIdle()
    expect(isOpen()).toBe(true)
    open(25, 'never')
    await lockIfIdle()
    expect(isOpen()).toBe(false)
  })

  it('locks if the time of the last activity is unknown', async () => {
    seedChromeStorage(unlockedVaultStorage(makeSession(), makeKeystore()))
    await lockIfIdle()
    expect(isOpen()).toBe(false)
  })

  it('starts counting at the unlock', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({ createdAt: 1 }),
      [STORAGE_KEYS.LAST_ACTIVITY]: 1
    })
    await storeVaultKey(makeKeystore(), 'id')
    await lockIfIdle()
    expect(isOpen()).toBe(true)
  })

  it('does not stay open for longer because the clock was set back', async () => {
    open(-600)
    await lockIfIdle()
    expect(isOpen()).toBe(true)
    expect(
      getChromeStorageSnapshot()[STORAGE_KEYS.LAST_ACTIVITY]
    ).toBeLessThanOrEqual(Date.now())
  })

  it('locks at the first activity after the computer slept', async () => {
    open(25)
    await recordActivity()
    expect(isOpen()).toBe(false)
  })

  it('leaves nothing in memory or on disk that opens the vault', async () => {
    open(25)
    await lockIfIdle()
    expect(Object.keys(getChromeStorageSnapshot()).sort()).toEqual([
      'session',
      `settings:${TEST_USER_ID}`
    ])
  })
})

describe('clearLegacyItems', () => {
  it('deletes the key and manifest that an earlier version left on disk', async () => {
    const encrypted = { version: 3, nonce: 'bg==', ciphertext: 'Yw==' }
    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSION]: makeSession(),
      [STORAGE_KEYS.ENCRYPTED_MANIFEST]: encrypted,
      keystore: makeKeystore(),
      manifest: makeManifestData(),
      is_locked: false
    })

    await clearLegacyItems()

    const disk = getDiskSnapshot()
    expect(Object.keys(disk).sort()).toEqual(['encrypted_manifest', 'session'])
    expect(disk[STORAGE_KEYS.ENCRYPTED_MANIFEST]).toEqual(encrypted)
  })
})
