import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})
// These need browser APIs that the tests do not have
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))
vi.mock('@/components/Screens/Bookmark', () => ({
  default: () => <p>Popup is open</p>
}))

import {
  AuthSessionProvider,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { ManifestProvider } from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import { PASSWORD_UNLOCK_ERRORS } from '@/components/hooks/queries/useQueryPassword'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { lockIfIdle } from '@/lib/idleLock'
import { setStorageItem } from '@/lib/storage'
import type { KeystoreData } from '@/lib/unlock'

import {
  closeBrowser,
  getChromeStorageSnapshot
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'

const PASSWORD = 'copper violin marsh'

const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const mak = () => stored<KeystoreData | undefined>(STORAGE_KEYS.KEYSTORE)?.mak

const user = userEvent.setup()
let server: FakeAuthServer

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <AuthSessionProvider>
      <ManifestProvider>
        <ToastProvider>
          <NavigationProvider>{children}</NavigationProvider>
        </ToastProvider>
      </ManifestProvider>
    </AuthSessionProvider>
  </QueryClientProvider>
)

async function register() {
  const { result, unmount } = renderHook(() => useQueryAuth(), { wrapper })
  await act(() =>
    result.current.register.mutateAsync({ login: 'sam', password: PASSWORD })
  )
  unmount()
}

const openPage = (where: 'library' | 'popup' = 'library') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {where === 'library' ? <App /> : <Root />}
    </QueryClientProvider>
  )

const unlock = async (password = PASSWORD) =>
  user.type(await screen.findByLabelText('Password'), `${password}{Enter}`)

const isOpen = (where: 'library' | 'popup') =>
  where === 'library'
    ? screen.findByRole('button', { name: 'Add bookmark' })
    : screen.findByText('Popup is open')

let firstMak: string | undefined
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  server = new FakeAuthServer().install()
  await register()
  firstMak = mak()
  server.requests = []
})

describe.each(['library', 'popup'] as const)(
  'unlocking with the password (%s)',
  (where) => {
    it('opens the vault without signing in again', async () => {
      closeBrowser()
      openPage(where)
      await unlock()
      expect(await isOpen(where)).toBeInTheDocument()
      expect(mak()).toBe(firstMak)
      expect(server.paths()).not.toContain('/auth/login')
      expect(server.received(PASSWORD)).toBe(false)
      expect(server.sessions).toHaveLength(1)
    })

    it('works offline', async () => {
      closeBrowser()
      vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
      openPage(where)
      await unlock()
      expect(await isOpen(where)).toBeInTheDocument()
    })

    it('stays locked after a wrong password', async () => {
      closeBrowser()
      openPage(where)
      await unlock('not the password')
      await screen.findByText(PASSWORD_UNLOCK_ERRORS.wrongPassword)
      expect(mak()).toBeUndefined()
      await user.clear(screen.getByLabelText('Password'))
      await unlock()
      expect(await isOpen(where)).toBeInTheDocument()
    })
  }
)

it('an idle vault asks for the password in the open page', async () => {
  openPage()
  await isOpen('library')
  await setStorageItem(STORAGE_KEYS.LAST_ACTIVITY, Date.now() - 21 * 60_000)
  await act(() => lockIfIdle())
  expect(await screen.findByText('Unlock your vault')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Add bookmark' })).toBeNull()
  await unlock()
  expect(await isOpen('library')).toBeInTheDocument()
})

it('does not open a device that was signed out from elsewhere', async () => {
  closeBrowser()
  openPage()
  await screen.findByText('Unlock your vault')
  server.endSessions(() => true, 'session_revoked')
  await unlock()
  await waitFor(() => expect(stored(STORAGE_KEYS.SESSION)).toBeUndefined())
  await waitFor(() => expect(mak()).toBeUndefined())
  expect(stored(STORAGE_KEYS.ENCRYPTED_MANIFEST)).toBeUndefined()
  expect(await screen.findByLabelText('Email or username')).toBeInTheDocument()
})

it('can sign out instead', async () => {
  closeBrowser()
  openPage()
  await user.click(await screen.findByRole('button', { name: 'Logout' }))
  expect(await screen.findByLabelText('Email or username')).toBeInTheDocument()
  expect(stored(STORAGE_KEYS.SESSION)).toBeUndefined()
})

it('a session of an earlier version signs in fully once', async () => {
  const session = stored<AuthSession>(STORAGE_KEYS.SESSION)
  expect(session.hasLoginKey).toBe(true)
  await setStorageItem(STORAGE_KEYS.SESSION, {
    ...session,
    hasLoginKey: undefined
  })
  closeBrowser()
  openPage()
  await user.type(await screen.findByLabelText('Email or username'), 'sam')
  await unlock()
  expect(await isOpen('library')).toBeInTheDocument()
  expect(stored<AuthSession>(STORAGE_KEYS.SESSION).hasLoginKey).toBe(true)
})
