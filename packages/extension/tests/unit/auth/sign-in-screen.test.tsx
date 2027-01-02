import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
import { constructAadManifest, constructAadWmk } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveSubKeys,
  encryptAEAD,
  uint8ArrayToBase64
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { clearVaultStorage } from '@/lib/vaultLock'

import { openPage, PASSWORD } from '../../helpers/app'
import { expectConsoleError } from '../../helpers/console'
import { mak } from '../../helpers/device'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makeManifestData } from '../../helpers/fixtures'

vi.mock('@/components/hooks/usePopupSize', () => ({ default: () => {} }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))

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
  openPage(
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
  )

const user = userEvent.setup()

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
  it.each(['popup', 'library'] as const)(
    'goes on with the sign-in form if an older server does not sign in by itself, and is then out of reach (%s)',
    async (where) => {
      server.registerLogsIn = false
      server.override = (path) =>
        path === '/auth/login' ? 'offline' : undefined
      show(where, where === 'popup' ? '/register' : '/login')
      if (where === 'library') {
        await user.click(await screen.findByText(/Create an account/))
      }
      await submit()
      await screen.findByText('Your account was created. Sign in to continue.')
      expect(screen.queryByLabelText('Confirm password')).toBeNull()

      server.override = () => undefined
      await submit()
      expect(await screen.findByText('0 bookmarks')).toBeInTheDocument()
      expect(server.manifests.size).toBe(1)
    }
  )

  it('does not take a vault that failed to load for an empty one', async () => {
    expectConsoleError(/^Failed to load the manifest/)
    const { unmount } = show('popup', '/register')
    await submit()
    await screen.findByText('0 bookmarks')
    unmount()

    server.override = (path) =>
      path === '/vault/manifest'
        ? { status: 500, body: { error: 'down' } }
        : undefined
    server.requests = []
    await clearVaultStorage()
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
    await waitFor(() => expect(screen.queryByText(MESSAGE)).toBeNull())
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

    await clearVaultStorage()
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
