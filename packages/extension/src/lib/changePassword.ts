/**
 * Changing the password. Only the key that wraps the master key changes, so the
 * vault and the PIN keep working. Protocol and rules: packages/api/README.md,
 * "Login keys".
 */

import { fetchChangePassword, fetchLogout, fetchSession } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { KDF, STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveLoginKey,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { loginResponseToSession } from '@/lib/sessionBootstrap'
import { endSession, getSessionEnd } from '@/lib/sessionEnd'
import { withSessionLock } from '@/lib/sessionLock'
import { getStorageItem, setStorageItem } from '@/lib/storage'
import { unwrapMasterKey, wrapMasterKey } from '@/lib/unlock'

export const CHANGE_PASSWORD_ERRORS = {
  wrongPassword:
    'Wrong current password. If you just changed it, log out and sign in again.',
  signInAgain: 'Log out and sign in again, then retry.',
  unknownOutcome:
    'No answer from the server. Log out, then sign in with the new password, or the old one if that fails.'
}

function toError(error: unknown): Error {
  const { status, message } = error as Partial<ApiError>
  // Session ended, password changed elsewhere, or account not switched to a
  // login key yet: a new sign-in settles all of them
  if (status === 401 || status === 403 || status === 409) {
    return new Error(CHANGE_PASSWORD_ERRORS.signInAgain)
  }
  // The server may have made the change before the answer got lost. Not with a
  // 503, which means that it was too busy to try.
  if (status === -1 || (status && status >= 500 && status !== 503)) {
    return new Error(CHANGE_PASSWORD_ERRORS.unknownOutcome)
  }
  return new Error(message || 'Could not change the password')
}

/** @throws Error with a message for the user */
export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  await whenCryptoReady()

  // Renews the access token if it has expired, which the request below cannot
  await fetchSession().catch(() => {})

  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.userId || !session.kdf || !session.wrappedMk) {
    throw new Error(CHANGE_PASSWORD_ERRORS.signInAgain)
  }
  const { userId, kdf, wrappedMk } = session
  // The vault id is the user id, as in useQueryAuth
  const vaultId = userId

  const secrets: Uint8Array[] = []
  const secret = (bytes: Uint8Array) => {
    secrets.push(bytes)
    return bytes
  }

  try {
    const uek = secret(
      await deriveKeyFromPassword(currentPassword, base64ToUint8Array(kdf.salt))
    )
    let mk: Uint8Array
    try {
      mk = secret(unwrapMasterKey(wrappedMk, uek, userId, vaultId))
    } catch {
      throw new Error(CHANGE_PASSWORD_ERRORS.wrongPassword)
    }

    const newSalt = crypto.getRandomValues(new Uint8Array(KDF.saltLen))
    const newUek = secret(await deriveKeyFromPassword(newPassword, newSalt))
    const newWrappedMk = wrapMasterKey(mk, newUek, userId, vaultId)

    // The server cannot check this, and the old wrapped key is gone afterwards
    const check = secret(unwrapMasterKey(newWrappedMk, newUek, userId, vaultId))
    if (uint8ArrayToBase64(check) !== uint8ArrayToBase64(mk)) {
      throw new Error('Could not change the password')
    }

    const newKdfSalt = uint8ArrayToBase64(newSalt)
    // The change ends the session this browser is using. With the lock, another
    // page that notices does not sign out before the new session is stored.
    await withSessionLock(async () => {
      const { token } =
        (await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)) ?? {}
      if (!token) throw new Error(CHANGE_PASSWORD_ERRORS.signInAgain)

      const response = await fetchChangePassword(token, {
        auth_key: deriveLoginKey(uek),
        new_auth_key: deriveLoginKey(newUek),
        new_kdf_salt: newKdfSalt,
        wrapped_mk: newWrappedMk
      }).catch((error) => {
        const reason = getSessionEnd(error)
        // Waits for the lock, so it must not be awaited
        if (reason) endSession(token, reason).catch(() => {})
        throw toError(error)
      })

      // Not an answer of the API, such as the page of a proxy: keep the session
      if (
        !response?.token ||
        response.user_id !== userId ||
        response.kdf?.salt !== newKdfSalt ||
        response.wrapped_mk !== newWrappedMk
      ) {
        throw new Error(CHANGE_PASSWORD_ERRORS.unknownOutcome)
      }

      const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
      if (current?.token && current.userId === userId) {
        await setStorageItem(
          STORAGE_KEYS.SESSION,
          loginResponseToSession(response, { hasLoginKey: true })
        )
      } else {
        // Logged out meanwhile: do not sign in again
        fetchLogout(response.token).catch(() => {})
      }
    })
  } finally {
    zeroize(...secrets)
  }
}
