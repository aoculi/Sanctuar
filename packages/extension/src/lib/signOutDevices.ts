/**
 * Signing out other devices. The server asks for proof of the password, so that
 * someone with only a stolen session cannot keep the owner signed out.
 */

import { fetchEndSessions, type EndSessionsTarget } from '@/api/auth-api'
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
import { getStorageItem } from '@/lib/storage'

export const SIGN_OUT_ERRORS = {
  wrongPassword: 'Wrong password. No device was signed out.',
  // A thief with this session could use up the attempts: a new one has its own
  tooManyAttempts:
    'Too many attempts. No device was signed out. Wait a minute, then try again. If this keeps happening, log out and sign in again first.',
  signInAgain:
    'No device was signed out. Log out and sign in again, then retry.',
  serverTooOld:
    'No device was signed out: this server needs an update to work with this version.',
  // The server may have done it before its answer got lost. Doing it twice is fine
  notConfirmed:
    'The server did not confirm this. Check your connection, then try again.'
}

function toError(error: unknown): Error {
  const { status } = error as Partial<ApiError>
  switch (status) {
    case 403:
      return new Error(SIGN_OUT_ERRORS.wrongPassword)
    case 404:
      return new Error(SIGN_OUT_ERRORS.serverTooOld)
    case 429:
      return new Error(SIGN_OUT_ERRORS.tooManyAttempts)
    // Session ended, or account not switched to a login key yet
    case 401:
    case 409:
      return new Error(SIGN_OUT_ERRORS.signInAgain)
    default:
      return new Error(SIGN_OUT_ERRORS.notConfirmed)
  }
}

/** @throws Error with a message for the user */
export async function signOutDevices(
  password: string,
  target: EndSessionsTarget
): Promise<void> {
  await whenCryptoReady()

  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.userId || !session.kdf) {
    throw new Error(SIGN_OUT_ERRORS.signInAgain)
  }

  const uek = await deriveKeyFromPassword(
    password,
    base64ToUint8Array(session.kdf.salt)
  )
  try {
    const answer = await fetchEndSessions({
      auth_key: deriveLoginKey(uek),
      ...target
    }).catch((error) => {
      throw toError(error)
    })
    // Not an answer of the API, such as the page of a proxy
    if (typeof answer?.ended !== 'number') {
      throw new Error(SIGN_OUT_ERRORS.notConfirmed)
    }
  } finally {
    zeroize(uek)
  }
}
