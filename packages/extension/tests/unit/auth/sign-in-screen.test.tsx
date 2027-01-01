import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})
vi.mock('@/components/hooks/usePopupSize', () => ({ default: () => {} }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))

import { AuthSessionProvider } from '@/components/hooks/providers/useAuthSessionProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import {
  NavigationProvider,
  useNavigation
} from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { UnlockStateProvider } from '@/components/hooks/providers/useUnlockStateProvider'
import LockMessage from '@/components/parts/LockMessage'
import Login from '@/components/Screens/Login'
import Register from '@/components/Screens/Register'
import Toaster from '@/components/ui/Toaster'
import {
  constructAadManifest,
  constructAadWmk,
  STORAGE_KEYS
} from '@/lib/constants'
import {
  encryptAEAD,
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveSubKeys,
  uint8ArrayToBase64
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import type { KeystoreData } from '@/lib/unlock'

import { getChromeStorageSnapshot } from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makeManifestData } from '../../helpers/fixtures'

const PASSWORD = 'copper violin marsh'

let server: FakeAuthServer
beforeEach(() => {
  server = new FakeAuthServer().install()
})

function Page({ where }: { where: 'popup' | 'library' }) {
  const { route, navigate } = useNavigation()
  const { manifest } = useManifest()
  if (route === '/bookmark') {
    return <p>{manifest ? `${manifest.items.length} bookmarks` : 'No vault'}</p>
  }
  if (where === 'library') {
    return <LockMessage onUnlocked={() => navigate('/bookmark')} />
  }
  return route === '/register' ? <Register /> : <Login />
}

const show = (
  where: 'popup' | 'library' = 'popup',
  route: '/login' | '/register' = '/login'
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthSessionProvider>
        <UnlockStateProvider>
          <ManifestProvider>
            <ToastProvider>
              <NavigationProvider initialRoute={route}>
                <Page where={where} />
                <Toaster />
              </NavigationProvider>
            </ToastProvider>
          </ManifestProvider>
        </UnlockStateProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  )

const user = userEvent.setup()
const button = (name: string) => screen.getByRole('button', { name })
const mak = () =>
  (getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE] as KeystoreData).mak

async function submit(password = PASSWORD) {
  await user.type(await screen.findByLabelText('Email or username'), 'sam')
  await user.type(screen.getByLabelText('Password'), password)
  const confirmation = screen.queryByLabelText('Confirm password')
  if (confirmation) await user.type(confirmation, password)
  await user.keyboard('{Enter}')
}

const consentStep = () => screen.findByText('Update your account')

const masterKey = () => new Uint8Array(32).fill(7)
const makOf = (hkdfSalt: string) =>
  uint8ArrayToBase64(
    deriveSubKeys(masterKey(), base64ToUint8Array(hkdfSalt)).mak
  )

/** An account with a vault, as older versions left it on the server */
async function addOldAccount() {
  await whenCryptoReady()
  const account = server.addPasswordAccount('sam', { password: PASSWORD })
  const uek = await deriveKeyFromPassword(
    PASSWORD,
    base64ToUint8Array(account.kdfSalt)
  )
  const aad = new TextEncoder().encode(
    constructAadWmk(account.userId, account.userId)
  )
  const { nonce, ciphertext } = encryptAEAD(masterKey(), uek, aad)
  account.wrappedMk = uint8ArrayToBase64(
    new Uint8Array([...nonce, ...ciphertext])
  )
  const manifest = encryptAEAD(
    new TextEncoder().encode(JSON.stringify(makeManifestData().manifest)),
    base64ToUint8Array(makOf(account.hkdfSalt!)),
    new TextEncoder().encode(
      constructAadManifest(account.userId, account.userId)
    )
  )
  server.manifests.set(account.userId, {
    version: 1,
    nonce: uint8ArrayToBase64(manifest.nonce),
    ciphertext: uint8ArrayToBase64(manifest.ciphertext)
  })
  return account
}

describe('sign-up and sign-in', () => {
  it('opens the same vault without ever sending the password', async () => {
    const { unmount } = show('popup', '/register')
    await submit()
    expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
    const firstMak = mak()
    unmount()

    await chrome.storage.local.remove(Object.keys(getChromeStorageSnapshot()))
    show()
    await submit()
    expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
    expect(mak()).toBe(firstMak)
    expect(server.received(PASSWORD)).toBe(false)
  })

  it('completes a registration that stopped before the vault was made', async () => {
    server.override = (path, body) =>
      path === '/user/wmk' || body.ciphertext ? 'offline' : undefined
    const { unmount } = show('popup', '/register')
    await submit()
    await screen.findByText(/Could not initialize vault/)
    await user.click(button('Create Account'))
    expect(await screen.findByText(/sign in instead/)).toBeInTheDocument()
    unmount()

    server.override = () => undefined
    await chrome.storage.local.remove(Object.keys(getChromeStorageSnapshot()))
    show()
    await submit()
    expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
    expect(server.manifests.size).toBe(1)
  })

  it('does not take a vault that failed to load for an empty one', async () => {
    const { unmount } = show('popup', '/register')
    await submit()
    await screen.findByText('0 bookmarks')
    unmount()

    server.override = (path) =>
      path === '/vault/manifest'
        ? { status: 500, body: { error: 'down' } }
        : undefined
    server.requests = []
    await chrome.storage.local.remove(Object.keys(getChromeStorageSnapshot()))
    show()
    await submit()
    expect(await screen.findByText('No vault')).toBeInTheDocument()
    expect(server.requests.some((r) => r.body.includes('ciphertext'))).toBe(
      false
    )
  })
})

describe.each(['popup', 'library'] as const)(
  'an older account (%s)',
  (where) => {
    it('asks first, then opens the same vault and is switched', async () => {
      const account = await addOldAccount()
      show(where)
      await submit()

      await consentStep()
      expect(server.received(PASSWORD)).toBe(false)
      await user.click(button('Send password and sign in'))
      await waitFor(() =>
        expect(screen.queryByText('1 bookmarks')).toBeInTheDocument()
      )
      expect(account.password).toBeUndefined()
      expect(account.authKey).toBeDefined()
      expect(mak()).toBe(makOf(account.hkdfSalt!))
      expect(screen.getByRole('alert')).toBeEmptyDOMElement()
    })

    it('goes back without sending anything', async () => {
      await addOldAccount()
      show(where)
      await submit()
      await consentStep()
      await user.click(button('Back'))

      expect(screen.getByLabelText('Email or username')).toHaveValue('sam')
      expect(screen.getByLabelText('Password')).toHaveValue(PASSWORD)
      expect(screen.getByLabelText('Password')).toHaveFocus()
      expect(server.received(PASSWORD)).toBe(false)
    })
  }
)

describe('the question before the password is sent', () => {
  it('is not answered by pressing Enter again', async () => {
    await addOldAccount()
    show()
    await submit()
    await consentStep()
    expect(screen.getByRole('group')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(server.received(PASSWORD)).toBe(false)
  })

  it('leads back to the form if the password is wrong', async () => {
    const account = await addOldAccount()
    show()
    await submit('not the password')
    await consentStep()
    await user.click(button('Send password and sign in'))

    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveFocus()
    expect(account.password).toBe(PASSWORD)
  })
})

describe('switching an older account', () => {
  it('also works before its vault was ever opened', async () => {
    server.addPasswordAccount('sam', { password: PASSWORD })
    const { unmount } = show()
    await submit()
    await consentStep()
    await user.click(button('Send password and sign in'))
    await screen.findByText('0 bookmarks')
    const firstMak = mak()
    unmount()

    await chrome.storage.local.remove(Object.keys(getChromeStorageSnapshot()))
    show()
    await submit()
    await screen.findByText('0 bookmarks')
    expect(mak()).toBe(firstMak)
  })

  it('does not happen if the derived key does not open the vault', async () => {
    const account = await addOldAccount()
    account.kdfSalt = btoa('x'.repeat(32))
    show()
    await submit()
    await consentStep()
    await user.click(button('Send password and sign in'))

    expect(await screen.findByText('Unable to unlock')).toBeInTheDocument()
    expect(server.paths()).not.toContain('/auth/upgrade')
    expect(account.password).toBe(PASSWORD)
  })

  it('does not stop the sign-in when it fails, and says so', async () => {
    const account = await addOldAccount()
    server.override = (path) =>
      path === '/auth/upgrade' ? 'offline' : undefined
    show()
    await submit()
    await consentStep()
    await user.click(button('Send password and sign in'))

    expect(await screen.findByText('1 bookmarks')).toBeInTheDocument()
    expect(
      screen.getByText(/your account could not be updated/)
    ).toBeInTheDocument()
    expect(mak()).toBeDefined()
    expect(account.password).toBe(PASSWORD)
  })
})
