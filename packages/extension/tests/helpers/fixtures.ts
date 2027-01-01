import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import type { PinStoreData } from '@/lib/storage'
import type { KeystoreData } from '@/lib/unlock'

export const TEST_USER_ID = 'u_test_user_01'
export const TEST_VAULT_ID = TEST_USER_ID

export function makeSession(
  overrides: Partial<AuthSession> = {}
): AuthSession {
  const now = Date.now()
  return {
    userId: TEST_USER_ID,
    token: 'test-access-token',
    expiresAt: now + 60 * 60 * 1000,
    createdAt: now - 60 * 1000,
    kdf: {
      algo: 'argon2id',
      salt: 'c2FsdA==',
      m: 131072,
      t: 3,
      p: 1
    },
    wrappedMk: null,
    ...overrides
  }
}

export function makePinStore(
  overrides: Partial<PinStoreData> = {}
): PinStoreData {
  return {
    pinHash: 'aGFzaA==',
    pinHashSalt: 'c2FsdA==',
    pinKeySalt: 'c2FsdDI=',
    encryptedMak: 'bm9uY2VjaXBoZXJ0ZXh0',
    aadContext: {
      userId: TEST_USER_ID,
      vaultId: TEST_VAULT_ID,
      wmkLabel: 'wmk_v1',
      manifestLabel: 'manifest_v1'
    },
    userId: TEST_USER_ID,
    vaultId: TEST_VAULT_ID,
    version: 1,
    ...overrides
  }
}

export function makeKeystore(overrides: Partial<KeystoreData> = {}): KeystoreData {
  return {
    mak: 'bWFrYmFzZTY0',
    aadContext: {
      userId: TEST_USER_ID,
      vaultId: TEST_VAULT_ID,
      wmkLabel: 'wmk_v1',
      manifestLabel: 'manifest_v1'
    },
    ...overrides
  }
}

export function sessionStoragePayload(session: AuthSession) {
  return { [STORAGE_KEYS.SESSION]: session }
}

export function lockedVaultStorage(session: AuthSession, pinStore: PinStoreData) {
  return {
    [STORAGE_KEYS.SESSION]: session,
    [STORAGE_KEYS.IS_SOFT_LOCKED]: true,
    [getPinStoreKey(session.userId!)]: pinStore
  }
}

export function unlockedVaultStorage(
  session: AuthSession,
  keystore: KeystoreData
) {
  return {
    [STORAGE_KEYS.SESSION]: session,
    [STORAGE_KEYS.KEYSTORE]: keystore,
    [STORAGE_KEYS.IS_SOFT_LOCKED]: false
  }
}
