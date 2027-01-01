/**
 * Deleting the account. Nothing is removed from this device until the server has
 * confirmed that the account is gone.
 */

import { fetchDeleteAccount } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveLoginKey,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { forgetDeletedAccount, getSessionEnd } from '@/lib/sessionEnd'
import { getStorageItem } from '@/lib/storage'

export const DELETE_ACCOUNT_ERRORS = {
  wrongPassword: 'Wrong password. Nothing was deleted.',
  tooManyAttempts:
    'Too many attempts. Nothing was deleted. Wait a minute, then try again.',
  signInAgain: 'Nothing was deleted. Log out and sign in again, then retry.',
  // The server may have deleted the account before its answer got lost. Trying
  // again then finds out.
  notConfirmed:
    'The server did not confirm the deletion, so your data is still on this device. Check your connection, then try again.'
}

function toError(error: unknown): Error {
  const { status } = error as Partial<ApiError>
  switch (status) {
    case 403:
      return new Error(DELETE_ACCOUNT_ERRORS.wrongPassword)
    case 429:
      return new Error(DELETE_ACCOUNT_ERRORS.tooManyAttempts)
    // Session ended, or account not switched to a login key yet
    case 401:
    case 409:
      return new Error(DELETE_ACCOUNT_ERRORS.signInAgain)
    default:
      return new Error(DELETE_ACCOUNT_ERRORS.notConfirmed)
  }
}

/** @throws Error with a message for the user: this device is unchanged then */
export async function deleteAccount(password: string): Promise<void> {
  await whenCryptoReady()

  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.userId || !session.kdf) {
    throw new Error(DELETE_ACCOUNT_ERRORS.signInAgain)
  }

  const uek = await deriveKeyFromPassword(
    password,
    base64ToUint8Array(session.kdf.salt)
  )
  try {
    const answer = await fetchDeleteAccount({ auth_key: deriveLoginKey(uek) })
    // Not an answer of the API, such as the page of a proxy
    if (answer?.ok !== true) {
      throw new Error(DELETE_ACCOUNT_ERRORS.notConfirmed)
    }
  } catch (error) {
    // Deleted by an earlier attempt whose answer got lost, or by another device
    if (getSessionEnd(error) !== 'account_deleted') {
      throw error instanceof Error ? error : toError(error)
    }
  } finally {
    zeroize(uek)
  }
  await forgetDeletedAccount(session.userId)
}
