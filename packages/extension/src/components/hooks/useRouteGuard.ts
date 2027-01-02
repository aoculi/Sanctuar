import { useEffect, useRef } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useIsUnlocking } from '@/components/hooks/useIsUnlocking'
import { resolveAuthRoute } from '@/lib/authRouting'

export function useRouteGuard() {
  const { session, isLoading: authLoading, isAuthenticated } = useAuthSession()
  const {
    unlockState,
    isLoading: unlockLoading,
    canUnlockWithPin
  } = useUnlockState()
  const { manifest, isLoading: manifestLoading } = useManifest()
  const { route, navigate } = useNavigation()
  const isUnlocking = useIsUnlocking()
  const initialUserId = useRef<string | null>(null)
  const hasCapturedInitialState = useRef(false)

  useEffect(() => {
    if (!hasCapturedInitialState.current && !authLoading) {
      initialUserId.current = session.userId
      hasCapturedInitialState.current = true
    }

    if (authLoading || unlockLoading || manifestLoading) {
      return
    }
    // The forms move on by themselves. The bookmarks are not there yet, so a page
    // that is already saved would look new
    if (isUnlocking) return

    const decision = resolveAuthRoute({
      isAuthenticated,
      unlockState,
      canUnlockWithPin,
      currentRoute: route,
      initialUserId: initialUserId.current,
      sessionUserId: session.userId
    })

    if (decision.type === 'navigate') {
      navigate(decision.route)
    }
  }, [
    authLoading,
    unlockLoading,
    manifestLoading,
    isAuthenticated,
    unlockState,
    canUnlockWithPin,
    session.userId,
    manifest,
    isUnlocking,
    route,
    navigate
  ])
}
