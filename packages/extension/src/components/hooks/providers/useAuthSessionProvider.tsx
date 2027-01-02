import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState
} from 'react'

import type { KdfParams, LoginResponse } from '@/api/auth-api'
import { fetchRefreshToken } from '@/api/auth-api'
import { MIN_REFRESH_INTERVAL, STORAGE_KEYS } from '@/lib/constants'
import {
  bootstrapAuthSession,
  loginResponseToSession,
  storeRefreshedToken
} from '@/lib/sessionBootstrap'
import { confirmUnknownSession } from '@/lib/sessionCheck'
import { withSessionLock } from '@/lib/sessionLock'
import {
  clearStorageItem,
  getPinStore,
  getStorageItem,
  ownChanges,
  setStorageItem
} from '@/lib/storage'
import { clearVaultStorage, hasVaultCopy, lockVault } from '@/lib/vaultLock'

export type AuthSession = {
  userId: string | null
  token: string | null
  expiresAt: number | null
  /** When this device got the token */
  createdAt: number | null
  kdf: KdfParams | null
  wrappedMk: string | null
  /**
   * Names the vault key that `wrappedMk` leads to, once a password change has
   * replaced the first one. No other key is accepted then (see storeVaultKey)
   */
  keyId?: string | null
  /**
   * The account logs in with a login key. Missing in sessions of earlier versions
   * and for accounts that still use a password: these need a full sign-in after a
   * lock, which switches them (see lib/signIn)
   */
  hasLoginKey?: boolean
  /**
   * The server refused the token without saying that the session is over. It may
   * have lost its data, so this device keeps its copy of the vault until the user
   * decides (see lib/localCopy). Part of the session, so a sign-in or a logout
   * ends it.
   */
  unknownToServer?: boolean
  /** With `unknownToServer`: it does know the session, which started too long ago */
  isTooOld?: boolean
}

type AuthSessionContextType = {
  isLoading: boolean
  session: AuthSession
  isAuthenticated: boolean
  setSession: (
    response: LoginResponse,
    options: { hasLoginKey: boolean }
  ) => Promise<void>
  clearSession: (lockMode?: 'soft' | 'hard') => Promise<void>
}

const defaultSession: AuthSession = {
  userId: null,
  token: null,
  expiresAt: null,
  createdAt: null,
  kdf: null,
  wrappedMk: null
}

export const AuthSessionContext = createContext<AuthSessionContextType>({
  isLoading: true,
  session: defaultSession,
  isAuthenticated: false,
  setSession: async () => {},
  clearSession: async () => {}
})

export const useAuthSession = () => {
  const context = useContext(AuthSessionContext)
  if (!context) {
    throw new Error('useAuthSession must be used within an AuthSessionProvider')
  }
  return context
}

type AuthSessionProviderProps = {
  children: ReactNode
}

export function AuthSessionProvider({ children }: AuthSessionProviderProps) {
  const [session, setSessionState] = useState<AuthSession>(defaultSession)
  const [isLoading, setIsLoading] = useState(true)
  const [isAuthenticated, setIsAuthenticated] = useState(false)

  const clearSession = useCallback(
    async (lockMode: 'soft' | 'hard' = 'hard') => {
      if (lockMode === 'soft') {
        // Soft lock: Keep SESSION and the encrypted manifest
        // Check if PIN is configured to determine if soft lock is possible
        const pinStore = session.userId
          ? await getPinStore(session.userId)
          : null
        if (pinStore) {
          await lockVault().catch(() => {})
          return
        }
      }

      // Hard lock: Full logout
      // NOTE: PIN store and lock state are NOT cleared - they persist tied to the account
      // This allows users to log out and back in with PIN
      setSessionState(defaultSession)
      setIsAuthenticated(false)

      // Without the lock: a logout must never wait for a request of another page,
      // as the popup can close at any moment
      await clearVaultStorage().catch(() => {})
    },
    [session.userId]
  )

  useEffect(() => {
    const loadAndRefreshSession = async () => {
      const storedSession = await getStorageItem<AuthSession>(
        STORAGE_KEYS.SESSION
      )
      const result = await bootstrapAuthSession({
        storedSession,
        minRefreshIntervalMs: MIN_REFRESH_INTERVAL,
        fetchRefreshToken
      })

      if (result.kind === 'none') {
        const newSession = await withSessionLock(async () => {
          // Another page may have logged in, or changed the password, while the
          // server was answering
          const current = await getStorageItem<AuthSession>(
            STORAGE_KEYS.SESSION
          ).catch(() => null)
          if (current?.token && current.token !== storedSession?.token) {
            return current
          }
          // Signed out: the key and the manifest must not outlive the session
          await clearVaultStorage().catch(() => {})
          return null
        })
        setSessionState(newSession ?? result.session)
        setIsAuthenticated(newSession !== null)
        setIsLoading(false)
        return
      }

      let session: AuthSession | null = result.session
      if (result.persistSession) {
        try {
          session = await storeRefreshedToken(storedSession?.token ?? null, {
            token: result.persistSession.token!,
            expires_at: result.persistSession.expiresAt!
          })
        } catch (storageError) {
          console.warn(
            'Failed to save refreshed session to storage:',
            storageError
          )
        }
      } else {
        // The API client may have marked the session as unknown to the server, or
        // another page may have signed in or out
        session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
        if (!session?.token) session = null
      }
      if (session?.unknownToServer) {
        if (await hasVaultCopy()) {
          // The server may know it again. Not awaited: what is on this device
          // must open even if the server never answers
          void confirmUnknownSession()
        } else {
          await clearVaultStorage().catch(() => {})
          session = null
        }
      }
      // null: logged out in another page during the refresh
      setSessionState(session ?? defaultSession)
      setIsAuthenticated(session !== null)
      setIsLoading(false)
    }

    loadAndRefreshSession()
    // Initial bootstrap only — do not re-run when clearSession identity changes
  }, [])

  // Listen for storage changes to sync authentication state across windows/tabs
  useEffect(() => {
    const handleStorageChange = async (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      const change = ownChanges(changes, areaName)[STORAGE_KEYS.SESSION]
      if (!change) return

      const newSession = change.newValue as AuthSession | undefined

      // Session was cleared (logout in another window)
      if (!newSession || !newSession.token) {
        setSessionState(defaultSession)
        setIsAuthenticated(false)
        return
      }

      // Session was created/updated (login or refresh in another window)
      setSessionState(newSession)
      setIsAuthenticated(true)
    }

    chrome.storage.onChanged.addListener(handleStorageChange)

    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
    }
  }, [])

  const setSession = useCallback<AuthSessionContextType['setSession']>(
    async (response, options) => {
      const data = loginResponseToSession(response, options)

      setSessionState(data)
      setIsAuthenticated(true)
      clearStorageItem(STORAGE_KEYS.SIGN_OUT_NOTICE).catch(() => {})

      try {
        await withSessionLock(() => setStorageItem(STORAGE_KEYS.SESSION, data))

        // Verify it was saved - retry a few times in case of timing issues
        let verifySession: AuthSession | null = null
        for (let i = 0; i < 3; i++) {
          verifySession = await getStorageItem<AuthSession>(
            STORAGE_KEYS.SESSION
          )
          if (verifySession && verifySession.token) {
            break
          }
          if (i < 2) {
            // Wait a bit before retrying
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
        }

        if (!verifySession || !verifySession.token) {
          console.error(
            'Session verification failed: session not found in storage after retries'
          )
          throw new Error('Failed to verify session was saved')
        }
      } catch (error) {
        console.error('Failed to save session to storage:', error)
        throw error // Re-throw to ensure login fails if storage fails
      }
    },
    []
  )

  const contextValue: AuthSessionContextType = {
    isLoading,
    session,
    isAuthenticated,
    setSession,
    clearSession
  }

  return (
    <AuthSessionContext.Provider value={contextValue}>
      {children}
    </AuthSessionContext.Provider>
  )
}
