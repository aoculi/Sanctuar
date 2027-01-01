import { describe, expect, it } from 'vitest'
import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import {
  calculateUnlockState,
  checkAndApplyAutoLock
} from '@/components/hooks/providers/useUnlockStateProvider'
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

describe('checkAndApplyAutoLock', () => {
  it('removes keystore after idle timeout when PIN is configured', async () => {
    const session = makeSession({
      createdAt: Date.now() - 25 * 60 * 1000
    })
    seedChromeStorage({
      ...unlockedVaultStorage(session, makeKeystore()),
      [`settings:${TEST_USER_ID}`]: {
        showHiddenBookmarks: false,
        autoLockTimeout: '20min',
        useCodePin: true,
        theme: 'dark'
      },
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })

    await checkAndApplyAutoLock()

    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.KEYSTORE]).toBeUndefined()
    expect(snapshot[STORAGE_KEYS.SESSION]).toBeDefined()
  })

  it('deletes the key and manifest that an earlier version left on disk', async () => {
    const encrypted = { version: 3, nonce: 'bg==', ciphertext: 'Yw==' }
    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSION]: makeSession(),
      [STORAGE_KEYS.ENCRYPTED_MANIFEST]: encrypted,
      keystore: makeKeystore(),
      manifest: makeManifestData(),
      is_locked: false
    })

    await checkAndApplyAutoLock()

    const disk = getDiskSnapshot()
    expect(Object.keys(disk).sort()).toEqual(['encrypted_manifest', 'session'])
    expect(disk[STORAGE_KEYS.ENCRYPTED_MANIFEST]).toEqual(encrypted)
  })

  it('does not lock when idle period has not elapsed', async () => {
    const session = makeSession({ createdAt: Date.now() - 5 * 60 * 1000 })
    seedChromeStorage({
      ...unlockedVaultStorage(session, makeKeystore()),
      [`settings:${TEST_USER_ID}`]: {
        showHiddenBookmarks: false,
        autoLockTimeout: '20min',
        useCodePin: true,
        theme: 'dark'
      },
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })

    await checkAndApplyAutoLock()

    expect(getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]).toBeDefined()
  })
})
