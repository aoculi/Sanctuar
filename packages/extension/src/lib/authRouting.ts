import type { Route } from '@/components/hooks/providers/useNavigationProvider'
import type { UnlockState } from '@/components/hooks/providers/useUnlockStateProvider'

const PUBLIC_ROUTES: Route[] = [
  '/login',
  '/register',
  '/settings',
  '/pin-unlock'
]

const AUTH_ROUTES: Route[] = ['/login', '/register']

export function isPublicRoute(route: Route): boolean {
  return PUBLIC_ROUTES.includes(route)
}

export function isAuthRoute(route: Route): boolean {
  return AUTH_ROUTES.includes(route)
}

export type AuthRouteDecision =
  | { type: 'stay' }
  | { type: 'navigate'; route: Route }

export type ResolveAuthRouteInput = {
  isAuthenticated: boolean
  unlockState: UnlockState
  canUnlockWithPin: boolean
  currentRoute: Route
  /** userId captured when auth finished loading on popup open */
  initialUserId: string | null
  sessionUserId: string | null
}

/**
 * Pure routing rules for the popup auth/unlock flow.
 * Used by useRouteGuard and covered by unit tests.
 */
export function resolveAuthRoute(
  input: ResolveAuthRouteInput
): AuthRouteDecision {
  const {
    isAuthenticated,
    unlockState,
    canUnlockWithPin,
    currentRoute,
    initialUserId,
    sessionUserId
  } = input

  if (unlockState === 'loading') {
    return { type: 'stay' }
  }

  if (!isAuthenticated) {
    if (!isPublicRoute(currentRoute)) {
      return { type: 'navigate', route: '/login' }
    }
    return { type: 'stay' }
  }

  if (unlockState === 'locked') {
    const wasNotAuthenticatedInitially = initialUserId === null
    if (isAuthRoute(currentRoute) && wasNotAuthenticatedInitially) {
      return { type: 'stay' }
    }
    if (canUnlockWithPin && currentRoute !== '/pin-unlock') {
      return { type: 'navigate', route: '/pin-unlock' }
    }
    if (!canUnlockWithPin) {
      return { type: 'navigate', route: '/login' }
    }
    return { type: 'stay' }
  }

  if (unlockState === 'unlocked' && isAuthRoute(currentRoute)) {
    const wasAlreadyAuthenticated = initialUserId === sessionUserId
    if (wasAlreadyAuthenticated) {
      return { type: 'navigate', route: '/bookmark' }
    }
  }

  return { type: 'stay' }
}
