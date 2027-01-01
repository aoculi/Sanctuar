import { describe, expect, it } from 'vitest'
import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import {
  calculateUnlockState,
  checkAndApplyAutoLock
} from '@/components/hooks/providers/useUnlockStateProvider'
import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  TEST_USER_ID,
  SECRET_URL,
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
      [getPinStoreKey(TEST_USER_ID)]: makePinStore(),
      [STORAGE_KEYS.IS_SOFT_LOCKED]: true
    })

    const result = await calculateUnlockState(true, session)
    expect(result).toEqual({ state: 'locked', canUnlockWithPin: true })
  })

  it('ignores stale is_locked when keystore still exists (no PIN flash)', async () => {
    const session = makeSession()
    seedChromeStorage({
      ...unlockedVaultStorage(session, makeKeystore()),
      [STORAGE_KEYS.IS_SOFT_LOCKED]: true
    })

    const result = await calculateUnlockState(true, session)
    expect(result.state).toBe('unlocked')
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
    expect(snapshot[STORAGE_KEYS.IS_SOFT_LOCKED]).toBe(true)
    expect(snapshot[STORAGE_KEYS.SESSION]).toBeDefined()
  })

  it('leaves nothing readable on disk, but keeps the encrypted manifest', async () => {
    const encrypted = { version: 3, nonce: 'bg==', ciphertext: 'Yw==', etag: 'e' }
    seedChromeStorage({
      ...unlockedVaultStorage(
        makeSession({ createdAt: Date.now() - 25 * 60 * 1000 }),
        makeKeystore()
      ),
      [STORAGE_KEYS.MANIFEST]: makeManifestData(),
      [STORAGE_KEYS.ENCRYPTED_MANIFEST]: encrypted,
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })

    await checkAndApplyAutoLock()

    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.IS_SOFT_LOCKED]).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain(SECRET_URL)
    expect(snapshot[STORAGE_KEYS.ENCRYPTED_MANIFEST]).toEqual(encrypted)
  })

  it('removes a decrypted manifest left behind in an already locked vault', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession(),
      [STORAGE_KEYS.IS_SOFT_LOCKED]: true,
      [STORAGE_KEYS.MANIFEST]: makeManifestData(),
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })

    await checkAndApplyAutoLock()

    expect(
      getChromeStorageSnapshot()[STORAGE_KEYS.MANIFEST]
    ).toBeUndefined()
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
