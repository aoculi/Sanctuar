import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiClient: vi.fn()
}))

import { apiClient, createApiError } from '@/lib/api'
import { STORAGE_KEYS, getLockStateKey } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  uint8ArrayToBase64
} from '@/lib/crypto'
import {
  unlock as unlockWithKey,
  type KeystoreData,
  type UnlockInput
} from '@/lib/unlock'

import {
  getChromeStorageSnapshot,
  resetChromeStorage,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { TEST_USER_ID } from '../../helpers/fixtures'

// Unlike the shared fixtures, not the user id: a mix-up of both must fail
const VAULT_ID = 'v_test_vault'

type PasswordInput = Omit<UnlockInput, 'uek'> & { password: string }

const unlock = async ({ password, ...rest }: PasswordInput) =>
  unlockWithKey({
    ...rest,
    uek: await deriveKeyFromPassword(
      password,
      base64ToUint8Array(rest.kdf.salt)
    )
  })

const input: PasswordInput = {
  password: 'correct horse',
  userId: TEST_USER_ID,
  vaultId: VAULT_ID,
  kdf: {
    algo: 'argon2id',
    salt: btoa('s'.repeat(32)),
    m: 524288,
    t: 3,
    p: 1,
    hkdf_salt: btoa('h'.repeat(16))
  },
  wrappedMk: null
}

const keystore = () =>
  getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE] as KeystoreData | undefined

/** Opens a brand new vault, and returns what the server and device then hold */
async function firstUnlock() {
  vi.mocked(apiClient).mockResolvedValue({ data: { ok: true }, status: 200 })
  const result = await unlock(input)
  const [path, options] = vi.mocked(apiClient).mock.lastCall!
  const { wrapped_mk } = options!.body as { wrapped_mk: string }
  return { result, path, options, wrappedMk: wrapped_mk, mak: keystore()!.mak }
}

describe('first unlock', () => {
  it('uploads a wrapped master key and opens the vault', async () => {
    seedChromeStorage({ [STORAGE_KEYS.IS_SOFT_LOCKED]: true })

    const { result, path, options, wrappedMk, mak } = await firstUnlock()

    expect(result).toEqual({
      success: true,
      isFirstUnlock: true,
      newWrappedMk: wrappedMk
    })
    expect([path, options?.method]).toEqual(['/user/wmk', 'POST'])
    // nonce (24) + master key (32) + authentication tag (16)
    expect(base64ToUint8Array(wrappedMk)).toHaveLength(72)
    expect(base64ToUint8Array(mak)).toHaveLength(32)
    expect(keystore()!.aadContext).toEqual({
      userId: TEST_USER_ID,
      vaultId: VAULT_ID,
      wmkLabel: 'wmk_v1',
      manifestLabel: 'manifest_v1'
    })
    expect(getChromeStorageSnapshot()[STORAGE_KEYS.IS_SOFT_LOCKED]).toBe(false)
  })

  it('gives every vault its own key, even with the same password', async () => {
    const first = await firstUnlock()
    const second = await firstUnlock()

    expect(second.mak).not.toBe(first.mak)
  })

  it.each([
    ['fails', () => Promise.reject(createApiError(503, 'down')), 503],
    [
      'is refused',
      () => Promise.resolve({ data: { ok: false }, status: 200 }),
      500
    ]
  ])(
    'stays locked when the upload %s, as the key would be lost',
    async (_name, respond, status) => {
      vi.mocked(apiClient).mockImplementation(respond as never)

      await expect(unlock(input)).rejects.toMatchObject({
        status,
        details: { wmkUploadFailed: true, isFirstUnlock: true }
      })

      expect(keystore()).toBeUndefined()
    }
  )
})

describe('later unlock', () => {
  let wrappedMk: string
  let mak: string

  beforeEach(async () => {
    ;({ wrappedMk, mak } = await firstUnlock())
    resetChromeStorage()
    vi.mocked(apiClient).mockReset()
  })

  it('recovers the same key without uploading anything', async () => {
    const result = await unlock({ ...input, wrappedMk })

    expect(result).toEqual({ success: true, isFirstUnlock: false })
    expect(keystore()!.mak).toBe(mak)
    expect(apiClient).not.toHaveBeenCalled()
  })

  it('refuses a wrong password, and a key that is not intact or not ours', async () => {
    const altered = base64ToUint8Array(wrappedMk)
    altered[40] ^= 1

    for (const change of [
      { password: 'Correct horse' },
      { wrappedMk: uint8ArrayToBase64(altered) },
      { userId: 'someone-else' },
      { vaultId: 'another-vault' }
    ]) {
      await expect(unlock({ ...input, wrappedMk, ...change })).rejects.toThrow(
        'Unable to unlock'
      )
      expect(keystore()).toBeUndefined()
    }
    expect(apiClient).not.toHaveBeenCalled()
  })

  it('lifts the PIN lockout with the right password only', async () => {
    const key = getLockStateKey(TEST_USER_ID)
    const lockout = {
      failedPinAttempts: 3,
      lastFailedAttempt: 1,
      isHardLocked: true,
      hardLockedAt: 1
    }
    seedChromeStorage({ [key]: lockout })

    await unlock({ ...input, wrappedMk, password: 'wrong' }).catch(() => {})
    expect(getChromeStorageSnapshot()[key]).toEqual(lockout)

    await unlock({ ...input, wrappedMk })
    expect(getChromeStorageSnapshot()[key]).toBeUndefined()
  })
})
