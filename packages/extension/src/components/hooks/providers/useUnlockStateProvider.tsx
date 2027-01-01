import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState
} from 'react'

import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import {
  clearStorageItem,
  getAutoLockTimeout,
  getPinStore,
  getSettings,
  getStorageItem,
  parseAutoLockTimeout,
  setStorageItem
} from '@/lib/storage'
import { useAuthSession, type AuthSession } from './useAuthSessionProvider'

declare const browser: typeof chrome | undefined

export type UnlockState =
  | 'unlocked'
  | 'locked'
  | 'not-authenticated'
  | 'loading'

type UnlockStateResult = {
  state: UnlockState
  canUnlockWithPin: boolean
}

type UnlockStateContextType = {
  isLoading: boolean
  unlockState: UnlockState
  isUnlocked: boolean
  isLocked: boolean
  canUnlockWithPin: boolean
  refreshUnlockState: () => Promise<void>
}

const UnlockStateContext = createContext<UnlockStateContextType>({
  isLoading: true,
  unlockState: 'loading',
  isUnlocked: false,
  isLocked: false,
  canUnlockWithPin: false,
  refreshUnlockState: async () => {}
})

export const useUnlockState = () => {
  const context = useContext(UnlockStateContext)
  if (!context) {
    throw new Error('useUnlockState must be used within an UnlockStateProvider')
  }
  return context
}

type UnlockStateProviderProps = {
  children: ReactNode
}

export async function checkAndApplyAutoLock(): Promise<void> {
  const storageApi =
    typeof browser !== 'undefined' && browser.storage
      ? browser.storage
      : chrome.storage

  const result = await storageApi.local.get([
    STORAGE_KEYS.SESSION,
    STORAGE_KEYS.KEYSTORE,
    STORAGE_KEYS.IS_SOFT_LOCKED
  ])

  const session = result[STORAGE_KEYS.SESSION] as AuthSession | undefined
  const keystore = result[STORAGE_KEYS.KEYSTORE]
  const isLocked = result[STORAGE_KEYS.IS_SOFT_LOCKED] as boolean | undefined

  if (
    !session ||
    !session.userId ||
    !session.token ||
    !session.createdAt ||
    isLocked
  ) {
    return
  }

  if (!keystore) {
    return
  }

  // Check if user has PIN configured
  const pinStore = await getPinStore(session.userId)

  // Get settings for this user
  const settings = await getSettings(session.userId)
  const autoLockTimeout = settings?.autoLockTimeout || '20min'
  const autoLockTimeoutMs = parseAutoLockTimeout(autoLockTimeout)

  // If timeout is Infinity (never), don't auto-lock
  if (autoLockTimeoutMs === Infinity) {
    return
  }

  const now = Date.now()
  const timeSinceCreation = now - session.createdAt

  if (timeSinceCreation > autoLockTimeoutMs) {
    // If PIN is configured, lock and require PIN (soft lock - keep session)
    if (pinStore) {
      // Remove secrets before setting the lock flag so observers never see
      // keystore + is_locked at the same time (which would flash the PIN screen).
      // Only clear keystore — encrypted manifest can stay for offline PIN unlock
      await storageApi.local.remove([STORAGE_KEYS.KEYSTORE])
      await storageApi.local.set({ [STORAGE_KEYS.IS_SOFT_LOCKED]: true })
    }
    // If no PIN configured but timeout expired, this shouldn't happen
    // (timeout should be Infinity), but if it does, keep session unlocked
    // Don't clear session - user should stay logged in
  }
}

export async function calculateUnlockState(
  isAuthenticated: boolean,
  session: AuthSession
): Promise<UnlockStateResult> {
  if (!isAuthenticated || !session.userId || !session.token) {
    return { state: 'not-authenticated', canUnlockWithPin: false }
  }

  const storageApi =
    typeof browser !== 'undefined' && browser.storage
      ? browser.storage
      : chrome.storage

  // Single snapshot read — avoids inconsistent keystore vs lock-flag pairs
  const snapshot = await storageApi.local.get([
    STORAGE_KEYS.KEYSTORE,
    STORAGE_KEYS.IS_SOFT_LOCKED,
    getPinStoreKey(session.userId)
  ])

  const keystore = snapshot[STORAGE_KEYS.KEYSTORE]
  const pinStore = snapshot[getPinStoreKey(session.userId)]
  const canUnlockWithPin = !!pinStore

  // Keystore presence is the source of truth for "unlocked". A stale is_locked
  // flag can remain true briefly during unlock/auto-lock writes while keystore
  // still exists; treating that as locked incorrectly flashes the PIN screen.
  if (keystore) {
    return { state: 'unlocked', canUnlockWithPin: false }
  }

  return { state: 'locked', canUnlockWithPin }
}

export function UnlockStateProvider({ children }: UnlockStateProviderProps) {
  const { session, isAuthenticated, isLoading: authLoading } = useAuthSession()
  const [unlockState, setUnlockState] = useState<UnlockState>('loading')
  const [canUnlockWithPin, setCanUnlockWithPin] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [hasInitialized, setHasInitialized] = useState(false)

  const refreshUnlockState = useCallback(async () => {
    const result = await calculateUnlockState(isAuthenticated, session)
    setUnlockState(result.state)
    setCanUnlockWithPin(result.canUnlockWithPin)
  }, [isAuthenticated, session])

  useEffect(() => {
    // Don't calculate unlock state until auth has finished loading
    // This prevents race conditions where we calculate with stale session data
    if (authLoading) {
      if (!hasInitialized) {
        setIsLoading(true)
      }
      return
    }

    const loadState = async () => {
      // Only show loading spinner on initial load, not on refreshes
      // This prevents unmounting components (like PinUnlock) during state updates
      if (!hasInitialized) {
        setIsLoading(true)
        await checkAndApplyAutoLock()
      }
      await refreshUnlockState()
      setIsLoading(false)
      setHasInitialized(true)
    }

    loadState()
  }, [refreshUnlockState, authLoading, hasInitialized])

  useEffect(() => {
    const interval = setInterval(() => {
      refreshUnlockState()
    }, 30000)

    return () => clearInterval(interval)
  }, [refreshUnlockState])

  useEffect(() => {
    const handleStorageChange = async (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName !== 'local') return

      const relevantKeys = [
        STORAGE_KEYS.SESSION,
        STORAGE_KEYS.KEYSTORE,
        STORAGE_KEYS.IS_SOFT_LOCKED,
        STORAGE_KEYS.SETTINGS
      ]

      if (relevantKeys.some((key) => changes[key])) {
        await refreshUnlockState()
      }
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
    }
  }, [refreshUnlockState])

  const isUnlocked = unlockState === 'unlocked'
  const isLocked = unlockState === 'locked'

  const contextValue: UnlockStateContextType = {
    isLoading,
    unlockState,
    isUnlocked,
    isLocked,
    canUnlockWithPin,
    refreshUnlockState
  }

  return (
    <UnlockStateContext.Provider value={contextValue}>
      {children}
    </UnlockStateContext.Provider>
  )
}
