import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  fetchLogin,
  fetchLogout,
  fetchRegister,
  RegisterInput,
  RegisterResponse,
  type LoginInput,
  type LoginResponse
} from '@/api/auth-api'
import {
  fetchVault,
  fetchVaultManifest,
  putVaultManifest
} from '@/api/vault-api'
import {
  useAuthSession,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  saveManifestData,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import {
  createEmptyManifest,
  decryptManifest,
  encryptManifest
} from '@/lib/manifest'
import { getStorageItem } from '@/lib/storage'
import { unlock } from '@/lib/unlock'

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

  const login = useMutation<LoginResponse, ApiError, LoginInput>({
    mutationKey: QUERY_KEYS.login(),
    retry: false,
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: async (variables) => {
      // Phase 1: Authenticate
      setPhase('authenticating')
      const loginData = await fetchLogin(variables)

      // Set session immediately after login
      await setSession(loginData)

      // Phase 2: Fetch manifest
      setPhase('fetching')
      let encryptedManifest = await fetchVaultManifest().catch(() => null)

      // If no manifest exists, create vault and try again
      if (!encryptedManifest) {
        await fetchVault()
        encryptedManifest = await fetchVaultManifest().catch(() => null)
      }

      // Phase 3: Unlock vault (derive keys)
      setPhase('unlocking')
      await unlock({
        password: variables.password,
        userId: loginData.user_id,
        vaultId: loginData.user_id,
        kdf: loginData.kdf,
        wrappedMk: loginData.wrapped_mk
      })

      // Phase 4: Decrypt manifest (if it exists)
      if (encryptedManifest) {
        setPhase('decrypting')
        const manifest = await decryptManifest(encryptedManifest)
        const manifestData = {
          manifest,
          etag: encryptedManifest.etag,
          serverVersion: encryptedManifest.version
        }
        await saveManifestData(manifestData)
        setManifestFromLogin(manifestData)
      }

      return loginData
    },
    onSettled: () => {
      setPhase('idle')
    }
  })

  const register = useMutation<RegisterResponse, ApiError, RegisterInput>({
    mutationKey: QUERY_KEYS.register(),
    retry: false,
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: async (variables) => {
      // Phase 1: Register
      setPhase('authenticating')
      const registerData = await fetchRegister(variables)

      // After registration, perform login flow
      const loginData = await fetchLogin(variables)
      await setSession(loginData)

      // Phase 2: Fetch manifest
      setPhase('fetching')
      let encryptedManifest = await fetchVaultManifest().catch(() => null)
      if (!encryptedManifest) {
        await fetchVault()
        encryptedManifest = await fetchVaultManifest().catch(() => null)
      }

      // Phase 3: Unlock vault
      setPhase('unlocking')
      await unlock({
        password: variables.password,
        userId: loginData.user_id,
        vaultId: loginData.user_id,
        kdf: loginData.kdf,
        wrappedMk: loginData.wrapped_mk
      })

      // Phase 4: Create or decrypt manifest
      if (encryptedManifest) {
        // Manifest exists, decrypt it
        setPhase('decrypting')
        const manifest = await decryptManifest(encryptedManifest)
        const manifestData = {
          manifest,
          etag: encryptedManifest.etag,
          serverVersion: encryptedManifest.version
        }
        await saveManifestData(manifestData)
        setManifestFromLogin(manifestData)
      } else {
        // No manifest exists, create an empty one for new accounts
        setPhase('decrypting')
        const emptyManifest = createEmptyManifest(1)
        const encrypted = await encryptManifest(emptyManifest, 1)

        const result = await putVaultManifest({
          body: encrypted,
          headers: {} // No If-Match header needed for first write (version 1)
        })

        const manifestData = {
          manifest: emptyManifest,
          etag: result.etag,
          serverVersion: result.version
        }
        await saveManifestData(manifestData)
        setManifestFromLogin(manifestData)
      }

      return registerData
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
