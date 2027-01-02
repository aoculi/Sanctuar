import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useState
} from 'react'

import { useToast } from '@/components/hooks/providers/useToastProvider'

export type Route =
  | '/login'
  | '/register'
  | '/bookmark'
  | '/settings'
  | '/pin-unlock'
  | '/app'
  | '/tags'
  | '/help'

export type SettingsTab =
  | 'api'
  | 'security'
  | 'popup'
  | 'history'
  | 'import'
  | 'export'

type NavigationOptions = {
  bookmark?: string | null
  tag?: string | null
  /** Tab to open on the settings page */
  settingsTab?: SettingsTab
}

type NavigationContextType = {
  route: Route
  selectedBookmark: string | null
  /** Counts the times that a bookmark was asked for: each one gets a new form */
  bookmarkRequests: number
  selectedTag: string | null
  settingsTab: SettingsTab | null
  navigate: (route: Route, options?: NavigationOptions) => void
  /**
   * Shows an error, or clears the messages with null.
   * Kept for the auth and PIN hooks: new code should use `useToast`.
   */
  setFlash: (message: string | null) => void
}

export const NavigationContext = createContext<NavigationContextType>({
  route: '/login',
  selectedBookmark: null,
  bookmarkRequests: 0,
  selectedTag: null,
  settingsTab: null,
  navigate: () => {},
  setFlash: () => {}
})

/**
 * Hook to use the navigation context
 * Must be used within a NavigationProvider
 */
export const useNavigation = () => {
  const context = useContext(NavigationContext)
  if (!context) {
    throw new Error('useNavigation must be used within a NavigationProvider')
  }

  return context
}

type NavigationProviderProps = {
  children: ReactNode
  initialRoute?: Route
}

export function NavigationProvider({
  children,
  initialRoute = '/login'
}: NavigationProviderProps) {
  const [route, setRoute] = useState<Route>(initialRoute)
  const toast = useToast()
  const [selectedBookmark, setSelectedBookmark] = useState<string | null>(null)
  const [bookmarkRequests, setBookmarkRequests] = useState(0)
  const [selectedTag, setSelectedTagState] = useState<string | null>(null)
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null)

  const navigate = useCallback(
    (newRoute: Route, options?: NavigationOptions) => {
      toast.clearForNavigation()
      setRoute(newRoute)
      setSettingsTab(options?.settingsTab ?? null)

      if (options?.bookmark) {
        setSelectedBookmark(options.bookmark)
        setBookmarkRequests((count) => count + 1)
      } else {
        if (newRoute === '/bookmark') {
          setSelectedBookmark(null)
        }
      }

      if (options?.tag) {
        setSelectedTagState(options.tag)
      } else {
        if (newRoute !== '/app') {
          setSelectedTagState(null)
        }
      }

      // Update the browser URL to reflect the current route
      const url = new URL(window.location.href)
      if (newRoute === '/app') {
        url.searchParams.delete('route')
      } else {
        // Remove leading slash for URL parameter
        url.searchParams.set('route', newRoute.slice(1))
      }
      window.history.replaceState({}, '', url.toString())
    },
    [toast]
  )

  const setFlash = useCallback(
    (message: string | null) => {
      if (message === null) toast.clear()
      else toast.error(message)
    },
    [toast]
  )

  const contextValue: NavigationContextType = {
    route,
    selectedBookmark,
    bookmarkRequests,
    selectedTag,
    settingsTab,
    navigate,
    setFlash
  }

  return (
    <NavigationContext.Provider value={contextValue}>
      {children}
    </NavigationContext.Provider>
  )
}
