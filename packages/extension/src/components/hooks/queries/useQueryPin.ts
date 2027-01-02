/**
 * React Query hooks for PIN operations
 */

import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { getLockState } from '@/lib/lockState'
import { getSessionEnd } from '@/lib/sessionEnd'
import type { LockState } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'

import { loadReopenedVault, refreshExpiredToken } from './reopenVault'

export const QUERY_KEYS = {
  unlockWithPin: () => ['pin', 'unlock'] as const
}

export type PinPhase = 'idle' | 'verifying' | 'unlocking' | 'loading'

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
      const { data, isServerUnreadable } = await loadReopenedVault()
      setManifestFromLogin(data, { isServerUnreadable })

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
