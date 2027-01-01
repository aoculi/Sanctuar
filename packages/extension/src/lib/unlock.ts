/**
 * Unlock utilities for vault decryption
 *
 * This module handles the unlock flow:
 * - Opens the master key with the key derived from the password (UEK)
 * - Keeps MAK and aadContext in memory (chrome.storage.session) for manifest decryption
 * - Provides zeroize functionality to clear sensitive data
 */

import type { KdfParams } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { apiClient, createApiError, type ApiError } from '@/lib/api'
import { AAD_LABELS, AEAD, constructAadWmk, STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  zeroize as cryptoZeroize,
  decryptAEAD,
  deriveSubKeys,
  encryptAEAD,
  uint8ArrayToBase64
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import {
  recordFailedPinAttempt,
  resetLockState,
  getLockState
} from '@/lib/lockState'
import {
  forgetShare,
  openMakWithPin,
  PIN_ERRORS,
  PinRevokedError,
  setupPin,
  WrongPinError
} from '@/lib/pin'
import { withSessionLock } from '@/lib/sessionLock'
import {
  getPinStore,
  getStorageItem,
  setStorageItem,
  type AadContext
} from '@/lib/storage'

/**
 * Reset the auto-lock timer by updating session.createdAt to current time
 */
export function resetLockTimer(): Promise<void> {
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.userId && session?.token) {
      await setStorageItem(STORAGE_KEYS.SESSION, {
        ...session,
        createdAt: Date.now()
      })
    }
  })
}

/**
 * Vault key, in chrome.storage.session while the vault is unlocked
 */
export type KeystoreData = {
  mak: string // base64-encoded MAK
  aadContext: AadContext
}

/**
 * Input for unlock operation
 */
export type UnlockInput = {
  /** Derived from the password with kdf.salt. Wiped by unlock() */
  uek: Uint8Array
  userId: string
  vaultId: string
  kdf: KdfParams
  wrappedMk: string | null
}

/**
 * Result of unlock operation
 */
export type UnlockResult = {
  success: boolean
  isFirstUnlock: boolean
  /** The wrapped master key made by a first unlock */
  newWrappedMk?: string
}

const wmkAad = (userId: string, vaultId: string) =>
  new TextEncoder().encode(constructAadWmk(userId, vaultId))

/** @returns base64 of nonce (24B) || ciphertext, see lib/constants */
export function wrapMasterKey(
  mk: Uint8Array,
  uek: Uint8Array,
  userId: string,
  vaultId: string
): string {
  const { nonce, ciphertext } = encryptAEAD(mk, uek, wmkAad(userId, vaultId))
  const wmk = new Uint8Array(nonce.length + ciphertext.length)
  wmk.set(nonce, 0)
  wmk.set(ciphertext, nonce.length)
  return uint8ArrayToBase64(wmk)
}

/** @throws if the key is not the one it was wrapped with */
export function unwrapMasterKey(
  wrappedMk: string,
  uek: Uint8Array,
  userId: string,
  vaultId: string
): Uint8Array {
  const wmk = base64ToUint8Array(wrappedMk)
  return decryptAEAD(
    wmk.subarray(AEAD.nonceLen),
    wmk.subarray(0, AEAD.nonceLen),
    uek,
    wmkAad(userId, vaultId)
  )
}

/**
 * Performs the unlock flow:
 * 1. Unwraps or generates MK (Master Key) with the UEK
 * 2. Derives operational keys (KEK, MAK)
 * 3. Stores MAK and aadContext in chrome.storage.session
 * 4. Zeroizes all intermediate keys
 *
 * @param input - Unlock parameters (uek, userId, vaultId, kdf, wrappedMk)
 * @returns UnlockResult with success status and isFirstUnlock flag
 * @throws Error if unlock fails
 */
export async function unlock(input: UnlockInput): Promise<UnlockResult> {
  const { uek, userId, vaultId, kdf, wrappedMk } = input

  // Precondition: sodium ready
  await whenCryptoReady()

  let mk: Uint8Array
  let isFirstUnlock = false
  let newWrappedMk: string | undefined

  try {
    if (wrappedMk) {
      // Case 1: wrapped_mk is present - decrypt MK
      try {
        mk = unwrapMasterKey(wrappedMk, uek, userId, vaultId)
      } catch {
        throw new Error('Unable to unlock')
      } finally {
        cryptoZeroize(uek)
      }
    } else {
      // Case 2: wrapped_mk is null (first unlock ever)
      isFirstUnlock = true

      // Generate MK = RNG(32B)
      const sodium = (await import('libsodium-wrappers-sumo')).default
      await sodium.ready
      mk = sodium.randombytes_buf(32)

      // Wrap it: WMK = AEAD_UEK_ENC(MK, AAD_WMK, nonce=RNG(24B))
      const wmkBase64 = wrapMasterKey(mk, uek, userId, vaultId)
      newWrappedMk = wmkBase64

      // Zeroize UEK immediately after creating MK
      cryptoZeroize(uek)

      // POST /user/wmk with the chosen WMK format
      try {
        const response = await apiClient<{ ok: boolean }>('/user/wmk', {
          method: 'POST',
          body: { wrapped_mk: wmkBase64 }
        })

        if (!response.data?.ok) {
          throw new Error('Could not initialize vault')
        }
      } catch (error: unknown) {
        const apiError = error as ApiError
        const status = apiError.status || 500
        throw createApiError(status, 'Could not initialize vault', {
          wmkUploadFailed: true,
          isFirstUnlock: true
        })
      }
    }

    // Derive operational keys using HKDF
    const hkdfSalt = base64ToUint8Array(kdf.hkdf_salt || kdf.salt) // Fallback for backwards compatibility
    const { kek, mak } = deriveSubKeys(mk, hkdfSalt)

    // Build AAD context
    const aadContext: AadContext = {
      userId,
      vaultId,
      wmkLabel: AAD_LABELS.wmk,
      manifestLabel: AAD_LABELS.manifest
    }

    const keystoreData: KeystoreData = {
      mak: uint8ArrayToBase64(mak),
      aadContext
    }
    await setStorageItem(STORAGE_KEYS.KEYSTORE, keystoreData)

    // Lift the PIN lockout. A PIN that needs the server's half stays locked out
    // until renewPin() has set a new one.
    if ((await getPinStore(userId))?.version !== 2) await resetLockState(userId)

    // Zeroize local temporaries (MK, KEK, MAK)
    cryptoZeroize(mk, kek, mak)

    return {
      success: true,
      isFirstUnlock,
      newWrappedMk
    }
  } catch (error) {
    cryptoZeroize(uek)
    throw error
  }
}

/**
 * Unlock vault using PIN
 * Restores keystore from PIN-encrypted MAK
 *
 * @param pin - 6-digit PIN code
 * @returns UnlockResult with success status
 * @throws Error if PIN is invalid or too many attempts
 */
export async function unlockWithPin(pin: string): Promise<UnlockResult> {
  await whenCryptoReady()

  // Get session to determine which user's PIN store to use
  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session || !session.userId) {
    throw new Error('No session found')
  }

  // Get PIN store for this user
  const pinStore = await getPinStore(session.userId)
  if (!pinStore) {
    throw new Error('PIN not configured')
  }

  // Check lock state using user-specific key
  const lockState = await getLockState(session.userId)
  if (lockState.isHardLocked) {
    throw new Error(PIN_ERRORS.needsPassword)
  }

  let mak: Uint8Array
  try {
    mak = await openMakWithPin(pin, pinStore)
  } catch (error) {
    if (error instanceof WrongPinError) {
      const { isHardLocked } = await recordFailedPinAttempt(
        session.userId,
        error.attemptsLeft
      )
      if (isHardLocked) await forgetShare()
    } else if (error instanceof PinRevokedError) {
      await recordFailedPinAttempt(session.userId, 0)
      await forgetShare()
    }
    throw error
  }

  const keystoreData: KeystoreData = {
    mak: uint8ArrayToBase64(mak),
    aadContext: pinStore.aadContext
  }

  await withSessionLock(async () => {
    // Logged out in another page meanwhile: the key must not come back
    const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (current?.userId !== session.userId) {
      await forgetShare()
      cryptoZeroize(mak)
      throw new Error('No session found')
    }
    // The idle timer first, or the next check could lock the vault right away
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...current,
      createdAt: Date.now()
    })
    await setStorageItem(STORAGE_KEYS.KEYSTORE, keystoreData)
  })
  await resetLockState(session.userId)

  // Set up by an earlier version: replace it, or try again at the next unlock
  if (pinStore.version !== 2) {
    setupPin(pin, keystoreData, session.userId, pinStore.vaultId).catch(
      (error) => console.warn('Failed to upgrade the PIN:', error)
    )
  }

  cryptoZeroize(mak)

  return {
    success: true,
    isFirstUnlock: false
  }
}
