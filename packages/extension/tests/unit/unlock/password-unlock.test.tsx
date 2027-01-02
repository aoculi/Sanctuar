import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { PASSWORD_UNLOCK_ERRORS } from '@/components/hooks/queries/useQueryPassword'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { setStorageItem } from '@/lib/storage'

import { authenticate, openPage, PASSWORD } from '../../helpers/app'
import { closeBrowser } from '../../helpers/chrome-storage'
import { mak, stored } from '../../helpers/device'
import { FakeAuthServer } from '../../helpers/fake-auth-server'

// These need browser APIs that the tests do not have
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))
vi.mock('@/components/Screens/Bookmark', () => ({
  default: () => <p>Popup is open</p>
}))

const user = userEvent.setup()
let server: FakeAuthServer

const open = (where: 'library' | 'popup' = 'library') =>
  openPage(where === 'library' ? <App /> : <Root />)

const unlock = async (password = PASSWORD) =>
  user.type(await screen.findByLabelText('Password'), `${password}{Enter}`)

const isOpen = (where: 'library' | 'popup') =>
  where === 'library'
    ? screen.findByRole('button', { name: 'Add bookmark' })
    : screen.findByText('Popup is open')

let firstMak: string | undefined
beforeEach(async () => {
  server = new FakeAuthServer().install()
  await authenticate('register')
  firstMak = mak()
  server.requests = []
})

describe.each(['library', 'popup'] as const)(
  'unlocking with the password (%s)',
  (where) => {
    it('opens the vault without signing in again', async () => {
      closeBrowser()
      open(where)
      await unlock()
      expect(await isOpen(where)).toBeInTheDocument()
      expect(mak()).toBe(firstMak)
      expect(server.paths()).not.toContain('/auth/login')
      expect(server.received(PASSWORD)).toBe(false)
      expect(server.sessions).toHaveLength(1)
    })

    it('stays locked after a wrong password', async () => {
      closeBrowser()
      open(where)
      await unlock('not the password')
      await screen.findByText(PASSWORD_UNLOCK_ERRORS.wrongPassword)
      expect(mak()).toBeUndefined()
      await user.clear(screen.getByLabelText('Password'))
      await unlock()
      expect(await isOpen(where)).toBeInTheDocument()
    })
  }
)

it('does not open a device that was signed out from elsewhere', async () => {
  closeBrowser()
  open()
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
  open()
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
  open()
  await user.type(await screen.findByLabelText('Email or username'), 'sam')
  await unlock()
  expect(await isOpen('library')).toBeInTheDocument()
  expect(stored<AuthSession>(STORAGE_KEYS.SESSION).hasLoginKey).toBe(true)
})
