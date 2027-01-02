import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect } from 'vitest'

import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import type { ManifestV1 } from '@/lib/types'

export const PASSWORD = 'copper violin marsh'
export const PIN = '493817'

export const AppProviders = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <AuthSessionProvider>
      <ManifestProvider>
        <ToastProvider>
          <NavigationProvider initialRoute='/login'>
            {children}
          </NavigationProvider>
        </ToastProvider>
      </ManifestProvider>
    </AuthSessionProvider>
  </QueryClientProvider>
)

/** A page with its own providers, such as <App /> or the popup's <Root /> */
export const openPage = (page: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>
  )

/**
 * Registers or signs in without the form, then closes the page. Each of the
 * `versions` is saved first, over the empty vault of a new account.
 */
export async function authenticate(
  how: 'register' | 'login',
  { login = 'sam', password = PASSWORD } = {},
  versions: ManifestV1[] = []
) {
  const { result, unmount } = renderHook(
    () => ({
      auth: useQueryAuth(),
      vault: useManifest(),
      isLoading: useAuthSession().isLoading
    }),
    { wrapper: AppProviders }
  )
  try {
    // The form is not there any sooner
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    await act(async () => {
      await result.current.auth[how].mutateAsync({ login, password })
    })
    for (const version of versions) {
      await waitFor(() => expect(result.current.vault.manifest).not.toBeNull())
      await act(async () => {
        await result.current.vault.save(version)
      })
    }
  } finally {
    unmount()
  }
}
