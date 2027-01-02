import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { fetchLogout, type LoginResponse } from '@/api/auth-api'
import {
  fetchVault,
  fetchVaultManifest,
  putVaultManifest,
  type VaultManifestResponse
} from '@/api/vault-api'
import {
  useAuthSession,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  saveManifestData,
  useManifest,
  type StoredManifestData
} from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { deriveLoginKey, zeroize } from '@/lib/crypto'
import { openVaultData, protectLocalCopy } from '@/lib/localCopy'
import { createEmptyManifest, encryptManifest } from '@/lib/manifest'
import { updateSession } from '@/lib/sessionBootstrap'
import {
  accountCreatedError,
  registerAccount,
  signIn,
  switchToLoginKey,
  type Credentials,
  type SignInResult
} from '@/lib/signIn'
import { renewPin } from '@/lib/pin'
import { clearStorageItem, getStorageItem } from '@/lib/storage'
import { unlock, type KeystoreData } from '@/lib/unlock'

export const QUERY_KEYS = {
  login: () => ['auth', 'login'] as const,
  register: () => ['auth', 'register'] as const,
  logout: () => ['auth', 'logout'] as const
}

export type AuthPhase =
  | 'idle'
  | 'authenticating'
  | 'fetching'
  | 'unlocking'
  | 'decrypting'

export const useQueryAuth = () => {
  const { setSession, clearSession } = useAuthSession()
  const { setManifestFromLogin, clear: clearManifest } = useManifest()
  const { setFlash } = useNavigation()
  const queryClient = useQueryClient()
  const [phase, setPhase] = useState<AuthPhase>('idle')

  /** Load and open the vault of the account that just signed in */
  const openVault = async (
    credentials: Credentials,
    { loginData, uek, needsSwitch }: SignInResult
  ) => {
    const { token } = loginData
    try {
      // Phase 2: Fetch manifest. Nothing is stored before it is certain that this
      // does not replace the last copy of a vault
      setPhase('fetching')
      let encryptedManifest: VaultManifestResponse | null = null
      let hasNoManifest = false
      let fetchError: unknown
      try {
        encryptedManifest = await fetchVaultManifest(token).catch(() => null)

        // If no manifest exists, create vault and try again
        if (!encryptedManifest) {
          await fetchVault(token)
          encryptedManifest = await fetchVaultManifest(token).catch((error) => {
            hasNoManifest = (error as ApiError)?.status === 404
            if (!hasNoManifest) fetchError = error
            return null
          })
        }
        await protectLocalCopy({
          loginData,
          uek,
          encryptedManifest,
          fetchError
        })
      } catch (error) {
        fetchLogout(token).catch(() => {})
        throw error
      }

      const previous = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
      // Another account: if this sign-in is interrupted, its copy must not be
      // taken for one of the new account
      if (previous?.userId && previous.userId !== loginData.user_id) {
        await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
      }
      await setSession(loginData, { hasLoginKey: !needsSwitch })

      // Signing in again after a browser restart, without a PIN: the session
      // from before is no longer used
      if (previous?.token && previous.token !== loginData.token) {
        fetchLogout(previous.token).catch(() => {})
      }

      // Phase 3: Unlock vault
      setPhase('unlocking')
      const loginKey = needsSwitch ? deriveLoginKey(uek) : null
      const { newWrappedMk } = await unlock({
        uek,
        userId: loginData.user_id,
        vaultId: loginData.user_id,
        kdf: loginData.kdf,
        wrappedMk: loginData.wrapped_mk
      })
      if (newWrappedMk) await updateSession({ wrappedMk: newWrappedMk })

      // Only now: opening the vault proved that this login key is right
      if (
        loginKey &&
        (await switchToLoginKey(credentials, loginData.token, loginKey))
      ) {
        await updateSession({ hasLoginKey: true })
      }

      // Phase 4: Decrypt the manifest, or create an empty one. Accounts can
      // lack one because their registration was interrupted. The server refuses
      // this first version if it has a manifest after all.
      setPhase('decrypting')
      const opened = await openVaultData(encryptedManifest)
      const { isStored, isServerUnreadable } = opened
      let manifestData: StoredManifestData | null = opened.data
      if (!manifestData && hasNoManifest) {
        const manifest = createEmptyManifest(1)
        const result = await putVaultManifest({
          body: await encryptManifest(manifest, 1),
          headers: {} // No If-Match header needed for first write (version 1)
        })
        manifestData = {
          manifest,
          etag: result.etag,
          serverVersion: result.version
        }
      }
      if (manifestData && !isStored) await saveManifestData(manifestData)
      if (manifestData || isServerUnreadable) {
        setManifestFromLogin(manifestData, { isServerUnreadable })
      }

      const keystore = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)
      if (keystore) {
        await renewPin(loginData.user_id, keystore).catch((error) =>
          console.warn('Failed to renew the PIN:', error)
        )
      }
    } finally {
      zeroize(uek)
    }
  }

  const login = useMutation<LoginResponse, ApiError, Credentials>({
    mutationKey: QUERY_KEYS.login(),
    retry: false,
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: async (variables) => {
      setPhase('authenticating')
      const result = await signIn(variables)
      await openVault(variables, result)
      return result.loginData
    },
    onSettled: () => {
      setPhase('idle')
    }
  })

  const register = useMutation<LoginResponse, ApiError, Credentials>({
    mutationKey: QUERY_KEYS.register(),
    retry: false,
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: async (variables) => {
      setPhase('authenticating')
      // Before the account exists
      await protectLocalCopy()
      const result = await registerAccount(variables)
      await openVault(variables, result).catch((error) => {
        // Signing in also completes a vault that is only half made. Errors of this
        // device, unlike those of the API, say themselves what to do
        throw error instanceof Error ? error : accountCreatedError(error)
      })
      return result.loginData
    },
    onSettled: () => {
      setPhase('idle')
    }
  })

  const logout = useMutation<void, ApiError, void>({
    mutationKey: QUERY_KEYS.logout(),
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: async () => {
      const session = await getStorageItem<AuthSession>(
        STORAGE_KEYS.SESSION
      ).catch(() => null)

      // Never wait for the server: logging out must work offline, and the popup
      // can close at any moment
      if (session?.token) {
        fetchLogout(session.token).catch((error) => {
          console.warn('Failed to revoke the server session:', error)
        })
      }

      await clearSession('hard')
      clearManifest()
      queryClient.clear()
    }
  })

  return {
    login,
    register,
    logout,
    phase
  }
}
