import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})
vi.mock('@/components/hooks/usePopupSize', () => ({ default: () => {} }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))

import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import {
  NavigationProvider,
  useNavigation
} from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import {
  UnlockStateProvider,
  useUnlockState
} from '@/components/hooks/providers/useUnlockStateProvider'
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

/** Like Screens/App: shows the library as soon as any page unlocked the vault */
function Library() {
  const { isAuthenticated } = useAuthSession()
  const { isLocked } = useUnlockState()
  const { manifest } = useManifest()
  return isAuthenticated && !isLocked && manifest ? (
    <p>Library open</p>
  ) : (
    <LockMessage onUnlocked={() => {}} />
  )
}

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
  route: '/login' | '/register' = '/login',
  page = <Page where={where} />
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthSessionProvider>
        <UnlockStateProvider>
          <ManifestProvider>
            <ToastProvider>
              <NavigationProvider initialRoute={route}>
                {page}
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
    show('popup', '/register')
    await submit()
    await screen.findByText(/Your account was created/)

    server.override = () => undefined
    await chrome.storage.local.remove(Object.keys(getChromeStorageSnapshot()))
    await submit()
    expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
    expect(server.manifests.size).toBe(1)
  })

  describe.each(['popup', 'library'] as const)(
    'creating an account (%s)',
    (where) => {
      async function signUp() {
        show(where, where === 'popup' ? '/register' : '/login')
        if (where === 'library') {
          await user.click(await screen.findByText(/Create an account/))
        }
        await submit()
      }

      it('works with the last try before the limit', async () => {
        server.triesLeft = 1
        await signUp()
        expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
      })

      it('says how long to wait, and works after that', async () => {
        server.triesLeft = 0
        await signUp()
        expect(
          await screen.findByText('Too many tries. Try again in 40 seconds.')
        ).toBeInTheDocument()

        server.triesLeft = 1
        await user.click(button('Create Account'))
        expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
      })

      it.each([
        ['a login', '/auth/login', 'offline'],
        ['the vault', '/vault', 'offline'],
        ['the vault key', '/user/wmk', 'lost'],
        ['the first save', 'PUT manifest', 'lost']
      ] as const)(
        'leads to the sign-in form if the connection fails at %s',
        async (_name, failing, how) => {
          server.registerLogsIn = failing !== '/auth/login'
          server.override = (path, body) =>
            path === failing ||
            (failing === 'PUT manifest' && body.ciphertext !== undefined)
              ? how
              : undefined
          await signUp()
          expect(
            await screen.findByText(
              'Your account was created. Sign in to continue.'
            )
          ).toBeInTheDocument()
          expect(
            screen.getByRole('heading', { name: 'Sign In' })
          ).toBeInTheDocument()
          expect(screen.queryByLabelText('Confirm password')).toBeNull()

          server.override = () => undefined
          await submit()
          expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
          expect(screen.queryByText(/Your account was created/)).toBeNull()
          expect(server.manifests.size).toBe(1)
        }
      )
    }
  )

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

describe('the message that the account was created', () => {
  const MESSAGE = 'Your account was created. Sign in to continue.'
  async function failAfterSignUp() {
    server.override = (path) => (path === '/user/wmk' ? 'offline' : undefined)
    await submit()
    await screen.findByText(MESSAGE)
    server.override = () => undefined
  }

  it('stays until the user signs in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      show('popup', '/register')
      await failAfterSignUp()
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
      expect(screen.getByText(MESSAGE)).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the library once the user signed in from the popup', async () => {
    const library = show('library', '/login', <Library />)
    await user.click(await screen.findByText(/Create an account/))
    await failAfterSignUp()

    const popup = show()
    const inPopup = within(popup.container)
    await user.type(await inPopup.findByLabelText('Email or username'), 'sam')
    await user.type(inPopup.getByLabelText('Password'), `${PASSWORD}{Enter}`)

    expect(
      await within(library.container).findByText('Library open')
    ).toBeInTheDocument()
    expect(screen.queryByText(MESSAGE)).toBeNull()
  })
})

describe.each(['popup', 'library'] as const)(
  'an older account (%s)',
  (where) => {
    it('opens the same vault and is switched', async () => {
      const account = await addOldAccount()
      show(where)
      await submit()
      await waitFor(() =>
        expect(screen.queryByText('1 bookmarks')).toBeInTheDocument()
      )
      expect(account.password).toBeUndefined()
      expect(account.authKey).toBeDefined()
      expect(mak()).toBe(makOf(account.hkdfSalt!))
      expect(screen.getByRole('alert')).toBeEmptyDOMElement()
    })
  }
)

describe('switching an older account', () => {
  it('also works before its vault was ever opened', async () => {
    server.addPasswordAccount('sam', { password: PASSWORD })
    const { unmount } = show()
    await submit()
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

    expect(await screen.findByText('Unable to unlock')).toBeInTheDocument()
    expect(server.paths()).not.toContain('/auth/upgrade')
    expect(account.password).toBe(PASSWORD)
  })

  it('does not stop the sign-in when it fails', async () => {
    const account = await addOldAccount()
    server.override = (path) =>
      path === '/auth/upgrade' ? 'offline' : undefined
    show()
    await submit()

    expect(await screen.findByText('1 bookmarks')).toBeInTheDocument()
    expect(mak()).toBeDefined()
    expect(account.password).toBe(PASSWORD)
  })
})
