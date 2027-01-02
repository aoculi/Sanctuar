import { useMutation } from '@tanstack/react-query'

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { base64ToUint8Array, deriveKeyFromPassword } from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { getSessionEnd } from '@/lib/sessionEnd'
import { getStorageItem } from '@/lib/storage'
import { unlock } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

import { loadReopenedVault, refreshExpiredToken } from './reopenVault'

export const QUERY_KEYS = {
  unlock: () => ['password', 'unlock'] as const
}

export const PASSWORD_UNLOCK_ERRORS = {
  wrongPassword: 'Wrong password.',
  signedOut: 'You were signed out. Please sign in again.',
  notLoaded: 'Your bookmarks could not be loaded. Please try again.'
}

const getSession = () => getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)

/** @throws Error with a message for the user. The vault stays locked then */
async function openWithPassword(password: string) {
  await whenCryptoReady()
  // Finds out first if this device was signed out from elsewhere
  await refreshExpiredToken()

  const session = await getSession()
  // Without a wrapped key, unlock() would make a new one
  if (!session?.userId || !session.kdf || !session.wrappedMk) {
    throw new Error(PASSWORD_UNLOCK_ERRORS.signedOut)
  }
  const { userId, kdf, wrappedMk } = session
  const uek = await deriveKeyFromPassword(
    password,
    base64ToUint8Array(kdf.salt)
  )
  try {
    // The vault id is the user id, as in useQueryAuth
    await unlock({ uek, userId, vaultId: userId, kdf, wrappedMk })
  } catch (error) {
    throw new Error(
      (error as Error).message === 'Unable to unlock'
        ? PASSWORD_UNLOCK_ERRORS.wrongPassword
        : PASSWORD_UNLOCK_ERRORS.notLoaded
    )
  }
  // Logged out in another page meanwhile: the key must not come back
  if ((await getSession())?.userId !== userId) {
    await lockVault().catch(() => {})
    throw new Error(PASSWORD_UNLOCK_ERRORS.signedOut)
  }
  return loadReopenedVault()
}

/**
 * Unlock the vault of this device with the password, while it is still signed in.
 * The password is not sent, and it works without the server.
 */
export function useQueryPassword() {
  const { setManifestFromLogin } = useManifest()

  return useMutation<void, Error, string>({
    mutationKey: QUERY_KEYS.unlock(),
    retry: false,
    mutationFn: async (password) => {
      // Show the progress first: deriving the keys blocks the page
      await new Promise((resolve) => setTimeout(resolve, 50))
      try {
        const { data, isServerUnreadable } = await openWithPassword(password)
        setManifestFromLogin(data, { isServerUnreadable })
      } catch (error) {
        if (error instanceof Error) throw error
        throw new Error(
          getSessionEnd(error as ApiError)
            ? PASSWORD_UNLOCK_ERRORS.signedOut
            : PASSWORD_UNLOCK_ERRORS.notLoaded
        )
      }
    }
  })
}
