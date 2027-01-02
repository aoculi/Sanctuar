import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { ConfirmProvider } from '@/components/hooks/providers/useConfirmProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import {
  NavigationProvider,
  Route,
  useNavigation
} from '@/components/hooks/providers/useNavigationProvider'
import { SettingsProvider } from '@/components/hooks/providers/useSettingsProvider'
import {
  UnlockStateProvider,
  useUnlockState
} from '@/components/hooks/providers/useUnlockStateProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useRouteGuard } from '@/components/hooks/useRouteGuard'

import Bookmark from '@/components/Screens/Bookmark'
import Login from '@/components/Screens/Login'
import PinUnlock from '@/components/Screens/PinUnlock'
import Register from '@/components/Screens/Register'
import {
  ConnectionNotice,
  UnknownSessionNotice,
  UnreadableVaultNotice,
  VaultSizeNotice
} from '@/components/parts/Notices'
import SaveStatus from '@/components/parts/SaveStatus'
import LoadingScreen from '@/components/ui/LoadingScreen'
import Toaster from '@/components/ui/Toaster'

import styles from './styles.module.css'

function RootContent() {
  useRouteGuard()
  const { route, bookmarkRequests } = useNavigation()
  const { isLoading: authLoading } = useAuthSession()
  const { isLoading: unlockLoading } = useUnlockState()
  const { isLoading: manifestLoading } = useManifest()

  // Don't render anything until we know the auth state
  // This prevents flash of login form when already authenticated
  const isInitializing = authLoading || unlockLoading || manifestLoading

  const renderRoute = () => {
    switch (route as Route) {
      case '/login':
        return <Login />
      case '/register':
        return <Register />
      case '/pin-unlock':
        return <PinUnlock />
      case '/bookmark':
      default:
        // The dialogs are inside, so locking the vault also closes them
        return (
          <ConfirmProvider>
            {/* A new form, also when one is open already */}
            <Bookmark key={bookmarkRequests} />
          </ConfirmProvider>
        )
    }
  }

  if (isInitializing) {
    return (
      <div className={styles.container}>
        <LoadingScreen />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      <Toaster placement='inline' />
      {route === '/bookmark' && (
        <>
          <SaveStatus />
          <ConnectionNotice />
          <UnknownSessionNotice where='popup' />
          <UnreadableVaultNotice />
          <VaultSizeNotice />
        </>
      )}
      {renderRoute()}
    </div>
  )
}

export default function Root() {
  return (
    <AuthSessionProvider>
      <SettingsProvider>
        <UnlockStateProvider>
          <ManifestProvider>
            <ToastProvider>
              <NavigationProvider>
                <RootContent />
              </NavigationProvider>
            </ToastProvider>
          </ManifestProvider>
        </UnlockStateProvider>
      </SettingsProvider>
    </AuthSessionProvider>
  )
}
