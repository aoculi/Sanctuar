import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})
// Needs browser APIs that the tests do not have
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))

import {
  AuthSessionProvider,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { ManifestProvider } from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import App from '@/components/Screens/App'
import { getPinStoreKey, STORAGE_KEYS } from '@/lib/constants'
import { DELETE_ACCOUNT_ERRORS } from '@/lib/deleteAccount'
import { SIGN_OUT_ERRORS } from '@/lib/signOutDevices'
import { setupPin } from '@/lib/pin'
import type { KeystoreData } from '@/lib/unlock'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makePinStore } from '../../helpers/fixtures'

const PASSWORD = 'copper violin marsh'
const NOTICE_DELETED =
  'This account was deleted, and its data was removed from this device.'

/** What this device holds, apart from the time of the last activity */
function localData() {
  const { [STORAGE_KEYS.SESSION]: session, ...rest } =
    getChromeStorageSnapshot()
  return { ...rest, token: (session as AuthSession | undefined)?.token }
}
const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const session = () => stored<AuthSession>(STORAGE_KEYS.SESSION)

const user = userEvent.setup()
let server: FakeAuthServer

const signInWrapper = ({ children }: { children: ReactNode }) => (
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
  const { result, unmount } = renderHook(() => useQueryAuth(), {
    wrapper: signInWrapper
  })
  await act(() =>
    result.current.register.mutateAsync({ login: 'sam', password: PASSWORD })
  )
  unmount()
}

/** An open library page, on Settings > Security */
async function openSecurity() {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <App initialRoute='/settings' />
    </QueryClientProvider>
  )
  const page = within(container)
  // Radix switches tabs on mouse down
  await user.click(await page.findByRole('tab', { name: 'Security' }))
  await page.findByText('Active sessions')
  return page
}

beforeEach(async () => {
  server = new FakeAuthServer().install()
  await register()
  const { userId } = session()
  await setupPin(
    '493817',
    stored<KeystoreData>(STORAGE_KEYS.KEYSTORE),
    userId!,
    userId!
  )
  server.requests = []
})

describe('deleting the account', () => {
  const deleteRequests = () =>
    server.paths().filter((path) => path === '/auth/delete').length

  async function submit(password = PASSWORD) {
    const page = await openSecurity()
    await user.click(page.getByRole('button', { name: 'Delete account' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByLabelText('Password'), password)
    await user.click(dialog.getByRole('checkbox'))
    const before = localData()
    await user.click(dialog.getByRole('button', { name: 'Delete account' }))
    return { dialog, before }
  }

  it('erases the account from every open page', async () => {
    const otherPage = await openSecurity()
    await submit()

    await vi.waitFor(() =>
      expect(screen.getAllByText(NOTICE_DELETED)).toHaveLength(2)
    )
    expect(otherPage.getByLabelText('Password')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(server.accounts.size).toBe(0)
    expect(server.received(PASSWORD)).toBe(false)
    // Only the mark that protects the next sign-in is about the account
    const left = Object.keys(getChromeStorageSnapshot())
    expect(left.filter((key) => !key.startsWith('login_key_account:'))).toEqual(
      [STORAGE_KEYS.SIGN_OUT_NOTICE]
    )
  })

  it('needs the password and the confirmation', async () => {
    const page = await openSecurity()
    await user.click(page.getByRole('button', { name: 'Delete account' }))
    const dialog = within(await screen.findByRole('dialog'))
    const button = dialog.getByRole('button', { name: 'Delete account' })
    expect(button).toBeDisabled()
    await user.type(dialog.getByLabelText('Password'), `${PASSWORD}{Enter}`)
    expect(button).toBeDisabled()
    expect(deleteRequests()).toBe(0)
    await user.click(dialog.getByRole('checkbox'))
    expect(button).toBeEnabled()
  })

  it('deletes nothing for a wrong password', async () => {
    const { dialog, before } = await submit('wrong password')
    await dialog.findByText(DELETE_ACCOUNT_ERRORS.wrongPassword)
    expect(server.accounts.size).toBe(1)
    expect(localData()).toEqual(before)
  })

  it.each([
    ['is out of reach', 'offline' as const, 'notConfirmed' as const],
    ['fails', { status: 500, body: {} }, 'notConfirmed' as const],
    [
      'is hidden behind a page',
      { status: 200, body: '<html>' },
      'notConfirmed' as const
    ],
    ['limits attempts', { status: 429, body: {} }, 'tooManyAttempts' as const],
    ['has an older account', { status: 409, body: {} }, 'signInAgain' as const],
    ['does not know it', { status: 401, body: {} }, 'signInAgain' as const]
  ])('keeps the local data if the server %s', async (_name, reply, message) => {
    server.override = (path) =>
      path === '/auth/delete' || path === '/auth/refresh' ? reply : undefined
    const { dialog, before } = await submit()
    await dialog.findByText(DELETE_ACCOUNT_ERRORS[message])
    expect(localData()).toEqual(before)
  })

  it('finds out on the next attempt if only the answer was lost', async () => {
    server.override = (path) => (path === '/auth/delete' ? 'lost' : undefined)
    const { dialog } = await submit()
    await dialog.findByText(DELETE_ACCOUNT_ERRORS.notConfirmed)
    expect(server.accounts.size).toBe(0)
    expect(session()).toBeTruthy()

    server.override = () => undefined
    await user.click(dialog.getByRole('button', { name: 'Delete account' }))
    await screen.findByText(NOTICE_DELETED)
    expect(session()).toBeUndefined()
  })
})

describe('active sessions', () => {
  const devices = () =>
    within(screen.getByRole('region', { name: 'Active sessions' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent)

  async function openWithOthers() {
    const userId = session().userId!
    server.addSession(userId, {
      browser: 'Chrome',
      os: 'Windows',
      last_used_at: Date.now() - 3_600_000
    })
    server.addSession(userId, { browser: null, os: null, last_used_at: null })
    await openSecurity()
    await screen.findByText('Chrome on Windows')
  }

  it('lists them, this device first', async () => {
    await openWithOthers()
    const [current, ...others] = devices()
    expect(current).toMatch(/^Firefox on LinuxThis device/)
    expect(current).not.toMatch(/Sign out/)
    expect(others).toHaveLength(2)
    expect(others.join()).toMatch(/Unknown browser/)
    expect(others.join()).not.toMatch(/This device/)
  })

  const CHROME = 'Sign out Chrome on Windows'
  const ALL = 'Sign out all other devices'

  /** Opens the dialog of a button, types the password and confirms */
  async function signOut(button: string, password = PASSWORD) {
    await user.click(screen.getByRole('button', { name: button }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByLabelText('Password'), password)
    await user.click(
      dialog.getByRole('button', {
        name: button === ALL ? 'Sign out all' : 'Sign out'
      })
    )
    return dialog
  }

  it('signs out one other device, with the password', async () => {
    await openWithOthers()
    await user.click(screen.getByRole('button', { name: CHROME }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Sign out' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(server.sessions).toHaveLength(3)

    await signOut(CHROME)
    await screen.findByText('Chrome on Windows is signed out.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(server.sessions).toHaveLength(2)
    await vi.waitFor(() => expect(devices()).toHaveLength(2))
    expect(session()).toBeTruthy()
    expect(server.received(PASSWORD)).toBe(false)
  })

  it('signs out all other devices', async () => {
    await openWithOthers()
    await signOut(ALL)
    await screen.findByText('All other devices are signed out.')
    await vi.waitFor(() => expect(devices()).toHaveLength(1))
    expect(server.sessions.map((s) => s.token)).toEqual([session().token])
  })

  it('signs out nothing for a wrong password', async () => {
    await openWithOthers()
    const dialog = await signOut(ALL, 'wrong password')
    await dialog.findByText(SIGN_OUT_ERRORS.wrongPassword)
    expect(server.sessions).toHaveLength(3)

    await user.clear(dialog.getByLabelText('Password'))
    await user.type(dialog.getByLabelText('Password'), PASSWORD)
    await user.click(dialog.getByRole('button', { name: 'Sign out all' }))
    await screen.findByText('All other devices are signed out.')
    expect(server.sessions).toHaveLength(1)
  })

  it.each([
    ['is out of reach', 'offline' as const, 'notConfirmed' as const],
    [
      'is hidden behind a page',
      { status: 200, body: '<html>' },
      'notConfirmed' as const
    ],
    // Never "signed out": earlier versions took a 404 for that
    ['is too old', { status: 404, body: {} }, 'serverTooOld' as const],
    ['limits attempts', { status: 429, body: {} }, 'tooManyAttempts' as const],
    ['has an older account', { status: 409, body: {} }, 'signInAgain' as const]
  ])('says so if the server %s', async (_name, reply, message) => {
    await openWithOthers()
    server.override = (path) =>
      path === '/auth/sessions/end' ? reply : undefined
    const dialog = await signOut(CHROME)
    await dialog.findByText(SIGN_OUT_ERRORS[message])
    expect(server.sessions).toHaveLength(3)
    expect(screen.queryByText(/is signed out/)).toBeNull()
  })

  it('offers to try again if the list cannot be loaded', async () => {
    server.override = (path) =>
      path === '/auth/sessions' ? 'offline' : undefined
    await openSecurity()
    await screen.findByText('Could not load your active sessions.')
    server.override = () => undefined
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Firefox on Linux')
  })

  it('returns to the sign-in form once signed out elsewhere', async () => {
    await openWithOthers()
    const userId = session().userId!
    seedChromeStorage({ [getPinStoreKey(userId)]: makePinStore({ userId }) })
    server.endSessions(() => true)
    await signOut(CHROME)
    const notice = await screen.findByText(/This device was signed out/)
    expect(notice).toHaveTextContent(/unsaved changes.*Set your PIN again/)

    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/This device was signed out/)).toBeNull()
    expect(stored(STORAGE_KEYS.SIGN_OUT_NOTICE)).toBeUndefined()
  })
})
