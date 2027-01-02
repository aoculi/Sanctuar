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

import {
  AuthSessionProvider,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { ManifestProvider } from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import { ChangePasswordModal } from '@/components/parts/ChangePasswordModal'
import Toaster from '@/components/ui/Toaster'
import { CHANGE_PASSWORD_ERRORS } from '@/lib/changePassword'
import { STORAGE_KEYS } from '@/lib/constants'
import { setupPin } from '@/lib/pin'
import { endSession } from '@/lib/sessionEnd'
import { unlockWithPin, type KeystoreData } from '@/lib/unlock'
import { clearVaultStorage, lockVault } from '@/lib/vaultLock'

import {
  closeBrowser,
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'

const OLD = 'copper violin marsh'
const NEW = 'seven quiet harbours'

const wrapper = ({ children }: { children: ReactNode }) => (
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

const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const session = () => stored<AuthSession>(STORAGE_KEYS.SESSION)
const mak = () => stored<KeystoreData>(STORAGE_KEYS.KEYSTORE).mak

async function authenticate(how: 'register' | 'login', password: string) {
  const { result, unmount } = renderHook(() => useQueryAuth(), { wrapper })
  try {
    await act(() => result.current[how].mutateAsync({ login: 'sam', password }))
  } finally {
    unmount()
  }
}

const onClose = vi.fn()
const user = userEvent.setup()

async function change(current: string, next = NEW, confirmation = next) {
  const { unmount } = render(
    <>
      <ChangePasswordModal open onClose={onClose} />
      <Toaster />
    </>,
    { wrapper }
  )
  await user.type(screen.getByLabelText('Current password'), current)
  await user.type(screen.getByLabelText('New password'), next)
  await user.type(screen.getByLabelText('Confirm new password'), confirmation)
  await user.keyboard('{Enter}')
  return unmount
}

const changeRequests = () =>
  server.paths().filter((path) => path === '/auth/password').length

let server: FakeAuthServer
beforeEach(async () => {
  onClose.mockReset()
  server = new FakeAuthServer().install()
  // With a server that can, the vault key changes too: see rekey.test.tsx
  server.canRekey = false
  await authenticate('register', OLD)
})

describe('changing the password', () => {
  it('opens the same vault with the new password only', async () => {
    const { token } = session()
    const sameMak = mak()
    const { kdfSalt, wrappedMk } = { ...server.accounts.get('sam')! }

    await change(OLD)
    expect(
      await screen.findByText(/Password changed.*The key of your vault stays/)
    ).toBeInTheDocument()
    expect(onClose).toHaveBeenCalledOnce()

    const account = server.accounts.get('sam')!
    expect(account.kdfSalt).not.toBe(kdfSalt)
    expect(account.wrappedMk).not.toBe(wrappedMk)
    expect(server.received(OLD) || server.received(NEW)).toBe(false)
    // Still signed in, with what a second change needs
    expect(session().token).not.toBe(token)
    expect(session().wrappedMk).toBe(account.wrappedMk)
    expect(session().kdf!.salt).toBe(account.kdfSalt)
    expect(mak()).toBe(sameMak)

    await clearVaultStorage()
    await expect(authenticate('login', OLD)).rejects.toMatchObject({
      status: 401
    })
    await authenticate('login', NEW)
    expect(mak()).toBe(sameMak)
  })

  it('can be done twice in a row', async () => {
    const unmount = await change(OLD)
    await screen.findByText(/Password changed/)
    unmount()
    await change(NEW, 'a third password')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2))
    await clearVaultStorage()
    await authenticate('login', 'a third password')
  })

  it('sends nothing for a wrong current password', async () => {
    await change('wrong')
    expect(
      await screen.findByText(CHANGE_PASSWORD_ERRORS.wrongPassword)
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByLabelText('Current password')).toHaveFocus()
    )
    expect(changeRequests()).toBe(0)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('sends nothing if the new passwords differ', async () => {
    await change(OLD, NEW, 'something else')
    expect(screen.getByText("The passwords don't match")).toBeInTheDocument()
    expect(screen.getByLabelText('Confirm new password')).toHaveFocus()
    expect(changeRequests()).toBe(0)
  })
})

describe('when the server does not change it', () => {
  it.each([
    ['the session ended', 401],
    ['the server has another login key', 403],
    ['the account was not switched to a login key', 409]
  ])('asks to sign in again if %s', async (_name, status) => {
    const before = session()
    server.override = (path) =>
      path === '/auth/password' ? { status, body: { error: 'no' } } : undefined
    await change(OLD)
    expect(
      await screen.findByText(CHANGE_PASSWORD_ERRORS.signInAgain)
    ).toBeInTheDocument()
    expect(session()).toEqual(before)
  })

  it('asks to sign in again if the device has no wrapped master key', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: { ...session(), wrappedMk: null }
    })
    await change(OLD)
    expect(
      await screen.findByText(CHANGE_PASSWORD_ERRORS.signInAgain)
    ).toBeInTheDocument()
  })

  it('leads to the new password if only the answer was lost', async () => {
    const sameMak = mak()
    server.override = (path) => (path === '/auth/password' ? 'lost' : undefined)
    const unmount = await change(OLD)
    await screen.findByText(CHANGE_PASSWORD_ERRORS.unknownOutcome)
    unmount()

    // This device still has the old session, and finds out that it is over
    await change(NEW, 'a third password')
    await screen.findByText(CHANGE_PASSWORD_ERRORS.signInAgain)
    expect(session()).toBeUndefined()

    await authenticate('login', NEW)
    expect(mak()).toBe(sameMak)
  })

  it('keeps the session if something else than the API answers', async () => {
    const before = session()
    server.override = (path) =>
      path === '/auth/password' ? { status: 200, body: '<html>' } : undefined
    await change(OLD)
    await screen.findByText(CHANGE_PASSWORD_ERRORS.unknownOutcome)
    expect(session()).toEqual(before)
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['never leaves', 'offline' as const],
    ['is a gateway error', { status: 502, body: {} }]
  ])(
    'does not claim to know the result if the answer %s',
    async (_n, reply) => {
      server.override = (path) =>
        path === '/auth/password' ? reply : undefined
      await change(OLD)
      expect(
        await screen.findByText(CHANGE_PASSWORD_ERRORS.unknownOutcome)
      ).toBeInTheDocument()
    }
  )
})

it('keeps the PIN working', async () => {
  const keystore = stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
  const userId = session().userId!
  await setupPin('493817', keystore, userId, userId)
  await change(OLD)
  await screen.findByText(/Password changed/)

  await lockVault()
  expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
  await unlockWithPin('493817')
  expect(mak()).toBe(keystore.mak)

  // Too many wrong PINs: the password brings the same PIN back
  await lockVault()
  for (const pin of ['1', '2', '3']) await unlockWithPin(pin).catch(() => {})
  await expect(unlockWithPin('493817')).rejects.toThrow('Too many')
  await authenticate('login', NEW)
  closeBrowser()
  await unlockWithPin('493817')
  expect(mak()).toBe(keystore.mak)
})

it('ends the session it replaces when signing in after a restart', async () => {
  seedChromeStorage({
    [STORAGE_KEYS.SESSION]: { ...session(), token: 'before-restart' }
  })
  closeBrowser()
  await authenticate('login', OLD)
  expect(server.paths()).toContain('/auth/logout')
  expect(session().token).not.toBe('before-restart')
})

it('does not sign in again after a logout during the change', async () => {
  server.override = (path) => {
    if (path === '/auth/password') void clearVaultStorage()
    return undefined
  }
  await change(OLD)
  await waitFor(() => expect(server.paths()).toContain('/auth/logout'))
  expect(session()).toBeUndefined()
})

it('survives another page that is refused during the change', async () => {
  const { token } = session()
  const sameMak = mak()
  let otherPage: Promise<void> | undefined
  server.override = (path) => {
    if (path === '/auth/password') {
      otherPage = endSession(token!, 'session_revoked')
    }
    return undefined
  }
  await change(OLD)
  await screen.findByText(/Password changed/)
  await otherPage
  expect(session().token).toBe(server.sessions[0].token)
  expect(mak()).toBe(sameMak)
})

it('works with an access token that has expired', async () => {
  server.sessions[0].tokenExpired = true
  await change(OLD)
  await screen.findByText(/Password changed/)
  expect(server.paths()).toContain('/auth/refresh')
})
