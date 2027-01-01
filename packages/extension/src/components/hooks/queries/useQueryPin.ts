/**
 * React Query hooks for PIN operations
 */

import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { fetchRefreshToken } from '@/api/auth-api'
import { fetchVaultManifest } from '@/api/vault-api'
import {
  useManifest,
  saveManifestData
} from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import {
  useAuthSession,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { type ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { getLockState } from '@/lib/lockState'
import { openNewerCopy } from '@/lib/localCopy'
import { decryptManifest } from '@/lib/manifest'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import { getSessionEnd, isUnexplainedRefusal } from '@/lib/sessionEnd'
import { getStorageItem, type LockState } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

export const QUERY_KEYS = {
  unlockWithPin: () => ['pin', 'unlock'] as const
}

export type PinPhase = 'idle' | 'verifying' | 'unlocking' | 'loading'

/**
 * Re-lock the vault to restore a consistent locked state.
 * Called when PIN crypto succeeds but the subsequent manifest fetch fails,
 * preventing the extension from being stuck in a partial "unlocked" state.
 */
async function relockVault(): Promise<void> {
  await lockVault().catch(() => {})
}

/** @throws if the server ended the session */
async function refreshExpiredToken(): Promise<void> {
  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.expiresAt || session.expiresAt - Date.now() > 60000) return
  try {
    await storeRefreshedToken(session.token, await fetchRefreshToken())
  } catch (error) {
    if (getSessionEnd(error)) throw error
    // Offline, or the server does not know the session: the unlock itself tells
    // whether it can do without the server
    console.warn('Token refresh failed in PIN unlock, continuing:', error)
  }
}

export const useQueryPin = () => {
  const { setManifestFromLogin } = useManifest()
  const { setFlash, navigate } = useNavigation()
  const { session } = useAuthSession()
  const [phase, setPhase] = useState<PinPhase>('idle')
  const [lockState, setLockState] = useState<LockState | null>(null)

  const unlockWithPinMutation = useMutation({
    mutationKey: QUERY_KEYS.unlockWithPin(),
    retry: false,
    onMutate: async () => {
      setFlash(null)
      const userId = session.userId || ''
      const state = await getLockState(userId)
      setLockState(state)
    },
    mutationFn: async (pin: string) => {
      // Phase 1: The PIN needs the server, and the token may have expired while
      // the browser was closed
      setPhase('verifying')
      await refreshExpiredToken()

      // Phase 2: Open the vault key
      const result = await unlockWithPin(pin)

      // Phase 3: Fetch and decrypt manifest from server
      setPhase('loading')
      try {
        let refusal: unknown
        const fromServer = await fetchVaultManifest().catch(
          (error: ApiError) => {
            // Offline, or the server does not know the session or has lost the
            // manifest: use the encrypted one on disk
            const canUseCopy =
              error?.status === -1 ||
              error?.status === 404 ||
              isUnexplainedRefusal(error)
            if (!canUseCopy) throw error
            refusal = error
            return null
          }
        )
        // Not stored again: a failed write would delete it, and it may be the
        // last one
        let manifestData = await openNewerCopy(fromServer)
        if (!manifestData) {
          if (!fromServer) throw refusal
          manifestData = {
            manifest: await decryptManifest(fromServer),
            etag: fromServer.etag,
            serverVersion: fromServer.version
          }
          await saveManifestData(manifestData)
        }
        setManifestFromLogin(manifestData)
      } catch (error) {
        // Re-lock the vault so the extension doesn't end up in an inconsistent
        // state where the keystore is set but no manifest is loaded.
        await relockVault()
        throw error
      }

      setPhase('idle')
      return result
    },
    onError: async (error: Error) => {
      setPhase('idle')
      const userId = session.userId || ''
      const state = await getLockState(userId)
      setLockState(state)

      // The session is over: the API client has already signed this device out,
      // and the sign-in form says why
      if (getSessionEnd(error)) navigate('/login')
    },
    onSuccess: () => {
      setPhase('idle')
    }
  })

  return {
    unlockWithPin: unlockWithPinMutation,
    phase,
    lockState
  }
}
