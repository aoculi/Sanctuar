import { useIsMutating, type UseMutationResult } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'

/**
 * For the screens with a sign-in form: show PasswordUnlock in its place, if this
 * device is signed in and only needs the password.
 * @param signIns - The form stays after one that failed, to show why
 */
export function usePasswordUnlock(
  ...signIns: Pick<UseMutationResult, 'isError'>[]
): boolean {
  const { isAuthenticated, session } = useAuthSession()
  const { isLocked, canUnlockWithPin } = useUnlockState()
  const isBusy = useIsMutating() > 0
  const hasFailed = signIns.some(({ isError }) => isError)

  const isPossible =
    isAuthenticated &&
    isLocked &&
    !canUnlockWithPin &&
    // KeptCopy does it then
    !session.unknownToServer &&
    !!session.hasLoginKey &&
    !!session.kdf &&
    !!session.wrappedMk
  const [isShown, setIsShown] = useState(isPossible)

  // A sign-in also passes through "signed in but locked", and an unlock through
  // "unlocked but nothing loaded": keep the same form during these
  useEffect(() => {
    if (!isAuthenticated || session.unknownToServer) setIsShown(false)
    else if (isPossible && !isBusy && !hasFailed) setIsShown(true)
  }, [isAuthenticated, session.unknownToServer, isPossible, isBusy, hasFailed])

  return isShown && isAuthenticated
}
