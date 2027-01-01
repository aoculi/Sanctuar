import type { UseMutationResult } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { LocalCopyKeptError } from '@/lib/localCopy'

/**
 * For the screens with a sign-in form. While the server does not know the session
 * of the copy on this device, they show KeptCopy first, and the form on request.
 * @param signIns - A stopped sign-in leads back to KeptCopy, which says why
 */
export function useKeptCopy(
  ...signIns: Pick<UseMutationResult<unknown, unknown>, 'error'>[]
) {
  const { isAuthenticated, session } = useAuthSession()
  const exists = isAuthenticated && !!session.unknownToServer
  const [wantsSignIn, setWantsSignIn] = useState(false)

  const refusal =
    signIns
      .map(({ error }) => error)
      .find((error) => error instanceof LocalCopyKeptError) ?? null
  useEffect(() => {
    if (refusal) setWantsSignIn(false)
  }, [refusal])

  return {
    exists,
    isShown: exists && !wantsSignIn,
    refusal,
    showSignIn: () => setWantsSignIn(true),
    showCopy: () => setWantsSignIn(false)
  }
}
