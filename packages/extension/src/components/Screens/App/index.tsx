import { useIsMutating } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'

import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { ConfirmProvider } from '@/components/hooks/providers/useConfirmProvider'
import { DeleteWithUndoProvider } from '@/components/hooks/providers/useDeleteWithUndoProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import {
  NavigationProvider,
  Route,
  useNavigation
} from '@/components/hooks/providers/useNavigationProvider'
import {
  SettingsProvider,
  useSettings
} from '@/components/hooks/providers/useSettingsProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import {
  UnlockStateProvider,
  useUnlockState
} from '@/components/hooks/providers/useUnlockStateProvider'
import { useLockTimerReset } from '@/components/hooks/useLockTimerReset'
import { recoverFocus } from '@/lib/focus'

import BookmarksView from '@/components/parts/BookmarksView'
import Help from '@/components/parts/Help'
import HiddenToggle from '@/components/parts/HiddenToggle'
import LockMessage from '@/components/parts/LockMessage'
import {
  ConnectionNotice,
  UnknownSessionNotice,
  UnreadableVaultNotice,
  VaultSizeNotice
} from '@/components/parts/Notices'
import SaveStatus from '@/components/parts/SaveStatus'
import Settings from '@/components/parts/Settings'
import SmartHeader from '@/components/parts/SmartHeader'
import Tags from '@/components/parts/Tags'
import ThemeToggle from '@/components/parts/ThemeToggle'
import { VaultHistory } from '@/components/parts/VaultHistory'
import Text from '@/components/ui/Text'
import Toaster from '@/components/ui/Toaster'

import styles from './styles.module.css'

/** Pages other than the bookmark list; any other route shows the list */
const PAGES: Route[] = ['/tags', '/settings', '/help']

function getInitialTags(selectedTag: string | null): string[] {
  if (selectedTag) {
    return [selectedTag]
  }
  const hash = window.location.hash
  if (hash?.startsWith('#tag=')) {
    const tagId = hash.substring(5)
    return tagId ? [tagId] : []
  }
  return []
}

/** Sign in, register, PIN unlock or opening the local copy (see hooks/queries) */
function isUnlockMutation(mutation: { options: { mutationKey?: unknown } }) {
  const key = mutation.options.mutationKey
  return (
    Array.isArray(key) &&
    (key[0] === 'pin' ||
      key[0] === 'local-copy' ||
      (key[0] === 'auth' && (key[1] === 'login' || key[1] === 'register')))
  )
}

function AppContent() {
  const { isLoading: authLoading, isAuthenticated } = useAuthSession()
  const { isLocked, isLoading: unlockLoading } = useUnlockState()
  const {
    manifest,
    isLoading: manifestLoading,
    isServerUnreadable
  } = useManifest()
  const { route, selectedTag, navigate } = useNavigation()
  const { settings } = useSettings()

  const [isAppLoading, setIsAppLoading] = useState(true)
  const initialLoadComplete = useRef(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>(() =>
    getInitialTags(selectedTag)
  )

  // Reset lock timer on user interaction
  useLockTimerReset()

  // Set here and not only in ThemeToggle, which the lock screen doesn't show
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme)
  }, [settings.theme])

  // The PIN and auth hooks may have moved to a popup route such as /login
  const handleUnlocked = useCallback(() => {
    if (!PAGES.includes(route)) navigate('/app')
  }, [route, navigate])

  // The keys are stored a moment before the bookmarks are loaded. Keep the lock
  // screen (and its progress or error) until there is something to show.
  const needsUnlock = !isAuthenticated || isLocked
  const wasLocked = useRef(false)
  const isUnlocking = useIsMutating({ predicate: isUnlockMutation }) > 0
  const showLockScreen =
    needsUnlock ||
    (wasLocked.current && (isUnlocking || (!manifest && !isServerUnreadable)))
  useEffect(() => {
    wasLocked.current = showLockScreen
  }, [showLockScreen])

  // Track initial loading state
  useEffect(() => {
    if (initialLoadComplete.current) return

    const allLoaded = !authLoading && !unlockLoading && !manifestLoading
    if (allLoaded) {
      initialLoadComplete.current = true
      setIsAppLoading(false)
    }
  }, [authLoading, unlockLoading, manifestLoading])

  // Sync selectedTag from navigation
  useEffect(() => {
    if (selectedTag) {
      setSelectedTags([selectedTag])
    }
  }, [selectedTag])

  // Signed out while Settings was open, such as by deleting the account: show
  // the sign-in form. Someone who was signed out may still open Settings.
  const wasAuthenticated = useRef(false)
  useEffect(() => {
    if (wasAuthenticated.current && !isAuthenticated && route === '/settings') {
      navigate('/app')
    }
    wasAuthenticated.current = isAuthenticated
  }, [isAuthenticated, route, navigate])

  // The form that had the focus is gone once the library shows
  const isLockScreenShown =
    !isAppLoading && showLockScreen && route !== '/settings'
  const wasLockScreenShown = useRef(false)
  useEffect(() => {
    if (wasLockScreenShown.current && !isLockScreenShown) {
      recoverFocus(() =>
        document.querySelector<HTMLElement>('[data-bookmarks-main]')
      )
    }
    wasLockScreenShown.current = isLockScreenShown
  }, [isLockScreenShown])

  if (isAppLoading) {
    return (
      <div className={styles.component}>
        <div className={styles.loading}>
          <Text size='3' color='light'>
            Loading...
          </Text>
        </div>
      </div>
    )
  }

  if (isLockScreenShown) {
    return <LockMessage onUnlocked={handleUnlocked} />
  }

  // Nothing to show until an earlier version is restored
  const needsRepair = !manifest && isServerUnreadable
  const isBookmarksRoute = !PAGES.includes(route) && !needsRepair

  const renderContent = () => {
    if (needsRepair && route !== '/settings' && route !== '/help') {
      return <VaultHistory />
    }
    switch (route) {
      case '/tags':
        return (
          <Tags searchQuery={searchQuery} onSearchChange={setSearchQuery} />
        )
      case '/settings':
        return <Settings />
      case '/help':
        return <Help />
      default:
        return null
    }
  }

  // The dialogs are inside, so locking the vault also closes them
  return (
    <ConfirmProvider>
      <DeleteWithUndoProvider>
        <SaveStatus />
        <div className={styles.component}>
          <div className={styles.header}>
            <SmartHeader />
            <div className={styles.headerToggles}>
              <HiddenToggle />
              <ThemeToggle />
            </div>
          </div>
          <ConnectionNotice />
          <UnknownSessionNotice where='library' />
          <UnreadableVaultNotice />
          <VaultSizeNotice />
          <div className={styles.content}>
            <div className={styles.container}>
              {isBookmarksRoute ? (
                <BookmarksView
                  searchQuery={searchQuery}
                  selectedTags={selectedTags}
                  onSearchChange={setSearchQuery}
                  onSelectedTagsChange={setSelectedTags}
                />
              ) : (
                <div className={styles.main}>{renderContent()}</div>
              )}
            </div>
          </div>
        </div>
      </DeleteWithUndoProvider>
    </ConfirmProvider>
  )
}

export default function App({
  initialRoute = '/app'
}: {
  initialRoute?: Route
}) {
  return (
    <AuthSessionProvider>
      <SettingsProvider>
        <UnlockStateProvider>
          <ManifestProvider>
            <ToastProvider>
              <NavigationProvider initialRoute={initialRoute}>
                <AppContent />
                <Toaster />
              </NavigationProvider>
            </ToastProvider>
          </ManifestProvider>
        </UnlockStateProvider>
      </SettingsProvider>
    </AuthSessionProvider>
  )
}
