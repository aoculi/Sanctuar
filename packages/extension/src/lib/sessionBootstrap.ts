import type { LoginResponse } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { getSessionEnd } from '@/lib/sessionEnd'
import { withSessionLock } from '@/lib/sessionLock'
import { getStorageItem, setStorageItem } from '@/lib/storage'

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
}

/**
 * A 200 may come from something else than the API, such as a proxy. Storing it as
 * the session would sign this device out, and erase its copy of the vault.
 */
function assertRefreshAnswer(answer: RefreshTokenResult): void {
  if (
    typeof answer?.token !== 'string' ||
    !answer.token ||
    typeof answer.expires_at !== 'number'
  ) {
    throw new Error('Not an answer of the API')
  }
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
  // If the server did not know the session last time, asking again must not keep
  // the page waiting: the provider does it once the page shows
  const shouldRefresh =
    !session.unknownToServer &&
    (timeUntilExpiry <= 0 || timeSinceCreation > deps.minRefreshIntervalMs)

  if (!shouldRefresh) {
    return { kind: 'ready', isAuthenticated: true, session }
  }

  try {
    const refreshResponse = await deps.fetchRefreshToken()
    assertRefreshAnswer(refreshResponse)
    const updatedSession: AuthSession = {
      ...session,
      token: refreshResponse.token,
      expiresAt: refreshResponse.expires_at,
      createdAt: now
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
    // Offline, or refused without a reason: the copy on this device stays. The
    // API client has marked the session if the server does not know it.
    return { kind: 'ready', isAuthenticated: true, session }
  }
}

/**
 * Store a refreshed token, unless the session changed during the request:
 * a logout in another page must not be undone, nor a new login overwritten.
 * @returns the session now in storage, or null after a logout
 * @throws if this is not an answer of the API
 */
export function storeRefreshedToken(
  refreshedFrom: string | null,
  refreshed: RefreshTokenResult
): Promise<AuthSession | null> {
  return withSessionLock(async () => {
    assertRefreshAnswer(refreshed)
    const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!current?.token) return null
    if (current.token !== refreshedFrom) return current

    const { unknownToServer: _, isTooOld: __, ...known } = current
    const updated: AuthSession = {
      ...known,
      token: refreshed.token,
      expiresAt: refreshed.expires_at,
      createdAt: Date.now()
    }
    await setStorageItem(STORAGE_KEYS.SESSION, updated)
    return updated
  })
}

/**
 * For what a sign-in finds out after the login answer: the wrapped master key that
 * a first unlock makes, and that the account was switched to a login key
 */
export function updateSession(
  changes: Partial<Pick<AuthSession, 'wrappedMk' | 'hasLoginKey'>>
): Promise<void> {
  return withSessionLock(async () => {
    const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!current?.token) return
    await setStorageItem(STORAGE_KEYS.SESSION, { ...current, ...changes })
  })
}

export function loginResponseToSession(
  response: LoginResponse,
  { hasLoginKey }: { hasLoginKey: boolean }
): AuthSession {
  return {
    userId: response.user_id,
    token: response.token,
    expiresAt: response.expires_at,
    // Not the time of the server: it is compared with the clock of this device
    createdAt: Date.now(),
    kdf: response.kdf,
    wrappedMk: response.wrapped_mk,
    ...(response.key_id ? { keyId: response.key_id } : {}),
    hasLoginKey
  }
}
