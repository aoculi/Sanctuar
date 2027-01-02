import type { UseMutationResult } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { LocalCopyKeptError } from '@/lib/localCopy'

/**
 * For the screens with a sign-in form. While the server does not know the session
 * of the copy on this device, they show KeptCopy first, and the form on request. If
 * the session is only too old, signing in is all it takes, so the form comes first.
 * @param signIns - A stopped sign-in leads back to KeptCopy, which says why
 */
export function useKeptCopy(
  ...signIns: Pick<UseMutationResult<unknown, unknown>, 'error'>[]
) {
  const { isAuthenticated, session } = useAuthSession()
  const exists = isAuthenticated && !!session.unknownToServer
  const [choice, setChoice] = useState<'form' | 'copy' | null>(null)
  const wantsSignIn = choice ? choice === 'form' : !!session.isTooOld

  const refusal =
    signIns
      .map(({ error }) => error)
      .find((error) => error instanceof LocalCopyKeptError) ?? null
  useEffect(() => {
    if (refusal) setChoice('copy')
  }, [refusal])

  return {
    exists,
    isShown: exists && !wantsSignIn,
    refusal,
    showSignIn: () => setChoice('form'),
    showCopy: () => setChoice('copy')
  }
}
