import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState
} from 'react'

import { getLockStateKey, STORAGE_KEYS } from '@/lib/constants'
import {
  clearLegacyItems,
  getPinStore,
  getSettings,
  getStorageItem,
  ownChanges,
  parseAutoLockTimeout
} from '@/lib/storage'
import { lockVault, pinWorksWithoutServer } from '@/lib/vaultLock'
import { useAuthSession, type AuthSession } from './useAuthSessionProvider'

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
  await clearLegacyItems().catch((error) => {
    console.warn('Failed to remove old data:', error)
  })

  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.userId || !session.token || !session.createdAt) return
  if (!(await getStorageItem(STORAGE_KEYS.KEYSTORE))) return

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
      await lockVault()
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

  if (await getStorageItem(STORAGE_KEYS.KEYSTORE)) {
    return { state: 'unlocked', canUnlockWithPin: false }
  }
  const pinStore = await getPinStore(session.userId)
  const canUnlockWithPin =
    !!pinStore &&
    (!session.unknownToServer || (await pinWorksWithoutServer(pinStore)))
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
      const relevantKeys = [
        STORAGE_KEYS.SESSION,
        STORAGE_KEYS.KEYSTORE,
        STORAGE_KEYS.SETTINGS,
        // After too many wrong PINs
        STORAGE_KEYS.PIN_SHARE,
        ...(session.userId ? [getLockStateKey(session.userId)] : [])
      ]

      const changed = ownChanges(changes, areaName)
      if (relevantKeys.some((key) => changed[key])) {
        await refreshUnlockState()
      }
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
    }
  }, [refreshUnlockState, session.userId])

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
