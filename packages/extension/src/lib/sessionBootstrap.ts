import type { LoginResponse } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { getSessionEnd } from '@/lib/sessionEnd'
import { withSessionLock } from '@/lib/sessionLock'
import {
  getStorageItem,
  setStorageItem,
  type PinStoreData
} from '@/lib/storage'

export type RefreshTokenResult = {
  token: string
  expires_at: number
}

export type SessionBootstrapResult =
  | {
      kind: 'none'
      isAuthenticated: false
      session: AuthSession
    }
  | {
      kind: 'ready'
      isAuthenticated: true
      session: AuthSession
      persistSession?: AuthSession
    }

const defaultSession: AuthSession = {
  userId: null,
  token: null,
  expiresAt: null,
  createdAt: null,
  kdf: null,
  wrappedMk: null
}

export type SessionBootstrapDeps = {
  storedSession: AuthSession | null
  now?: number
  minRefreshIntervalMs: number
  fetchRefreshToken: () => Promise<RefreshTokenResult>
  getPinStore: (userId: string) => Promise<PinStoreData | null>
}

/**
 * Decides auth state on popup open from storage + optional token refresh.
 */
export async function bootstrapAuthSession(
  deps: SessionBootstrapDeps
): Promise<SessionBootstrapResult> {
  const now = deps.now ?? Date.now()
  const session = deps.storedSession

  if (!session?.token || !session.expiresAt || !session.createdAt) {
    return { kind: 'none', isAuthenticated: false, session: defaultSession }
  }

  const timeUntilExpiry = session.expiresAt - now
  const timeSinceCreation = now - session.createdAt
  const shouldRefresh =
    timeUntilExpiry <= 0 || timeSinceCreation > deps.minRefreshIntervalMs

  if (!shouldRefresh) {
    return { kind: 'ready', isAuthenticated: true, session }
  }

  try {
    const refreshResponse = await deps.fetchRefreshToken()
    const updatedSession: AuthSession = {
      ...session,
      token: refreshResponse.token,
      expiresAt: refreshResponse.expires_at
    }
    return {
      kind: 'ready',
      isAuthenticated: true,
      session: updatedSession,
      persistSession: updatedSession
    }
  } catch (error) {
    // The session is over: the API client has signed this device out, so there is
    // nothing left that a PIN could open
    if (getSessionEnd(error)) {
      return {
        kind: 'none',
        isAuthenticated: false,
        session: defaultSession
      }
    }
    const apiError = error as ApiError
    if (apiError?.status === 401) {
      const pinStore = session.userId
        ? await deps.getPinStore(session.userId)
        : null
      if (pinStore) {
        return { kind: 'ready', isAuthenticated: true, session }
      }
      return { kind: 'none', isAuthenticated: false, session: defaultSession }
    }
    return { kind: 'ready', isAuthenticated: true, session }
  }
}

/**
 * Store a refreshed token, unless the session changed during the request:
 * a logout in another page must not be undone, nor a new login overwritten.
 * @returns the session now in storage, or null after a logout
 */
export function storeRefreshedToken(
  refreshedFrom: string | null,
  refreshed: RefreshTokenResult
): Promise<AuthSession | null> {
  return withSessionLock(async () => {
    const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!current?.token) return null
    if (current.token !== refreshedFrom) return current

    const updated: AuthSession = {
      ...current,
      token: refreshed.token,
      expiresAt: refreshed.expires_at
    }
    await setStorageItem(STORAGE_KEYS.SESSION, updated)
    return updated
  })
}

/**
 * A first unlock makes the wrapped master key after the login answer: keep it,
 * as changing the password needs it
 */
export function storeWrappedMk(wrappedMk: string): Promise<void> {
  return withSessionLock(async () => {
    const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!current?.token) return
    await setStorageItem(STORAGE_KEYS.SESSION, { ...current, wrappedMk })
  })
}

export function loginResponseToSession(response: LoginResponse): AuthSession {
  return {
    userId: response.user_id,
    token: response.token,
    expiresAt: response.expires_at,
    createdAt: response.created_at,
    kdf: response.kdf,
    wrappedMk: response.wrapped_mk
  }
}
