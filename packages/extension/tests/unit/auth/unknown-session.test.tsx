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
  useAuthSession,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  ManifestProvider,
  saveManifestData,
  type StoredEncryptedManifest
} from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { LOCAL_COPY_ERRORS } from '@/lib/localCopy'
import { encryptManifest } from '@/lib/manifest'
import { setupPin } from '@/lib/pin'
import { setSettings, setStorageItem } from '@/lib/storage'
import type { KeystoreData } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

import {
  closeBrowser,
  getChromeStorageSnapshot
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makeManifestData, SECRET_URL } from '../../helpers/fixtures'

const PASSWORD = 'copper violin marsh'
const PIN = '493817'
const KEPT = 'Your bookmarks are still here'

const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const session = () => stored<AuthSession>(STORAGE_KEYS.SESSION)
const copy = () =>
  stored<StoredEncryptedManifest>(STORAGE_KEYS.ENCRYPTED_MANIFEST)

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

async function register(login = 'sam') {
  const { result, unmount } = renderHook(
    () => ({ ...useQueryAuth(), isLoading: useAuthSession().isLoading }),
    { wrapper }
  )
  try {
    // The form is not there any sooner
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    await act(async () => {
      await result.current.register.mutateAsync({ login, password: PASSWORD })
    })
  } finally {
    unmount()
  }
}

/** Version 3 of the vault, with one bookmark, here and on the server */
async function saveBookmark() {
  const data = { ...makeManifestData(), etag: 'etag' }
  server.manifests.set(
    session().userId!,
    await encryptManifest(data.manifest, data.serverVersion)
  )
  await saveManifestData(data)
}

async function expireToken() {
  await setStorageItem(STORAGE_KEYS.SESSION, {
    ...session(),
    expiresAt: Date.now() - 1000
  })
}

/** The server was started with an empty database */
function emptyServer() {
  server = new FakeAuthServer().install()
  server.idOf = (login) => `u_${login}_again`
}

/** As an earlier version stored the session */
async function forgetLoginKey() {
  const { hasLoginKey: _, ...old } = session()
  await setStorageItem(STORAGE_KEYS.SESSION, old)
}

const openPage = (where: 'library' | 'popup' = 'library') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {where === 'library' ? <App /> : <Root />}
    </QueryClientProvider>
  )
const button = (name: string | RegExp) => screen.findByRole('button', { name })

async function openWithPassword(password = PASSWORD) {
  await user.type(await screen.findByLabelText('Password'), password)
  await user.click(await button('Open my bookmarks'))
}

async function signInAgain(login = 'sam') {
  await user.click(await button('Sign in again'))
  await user.type(await screen.findByLabelText('Email or username'), login)
  await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
}

async function exportedFile() {
  let file: Blob | undefined
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    file = blob as Blob
    return 'blob:x'
  })
  await user.click(await button('Export bookmarks'))
  await waitFor(() => expect(file).toBeDefined())
  return file!.text()
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  server = new FakeAuthServer().install()
  await register()
  await saveBookmark()
  await expireToken()
})

describe('without a PIN', () => {
  it('an open vault stays open and can be exported', async () => {
    emptyServer()
    const before = copy()
    openPage()

    expect(
      await screen.findByText(/server does not know this session/)
    ).toBeInTheDocument()
    expect(await exportedFile()).toContain(SECRET_URL)
    expect(copy()).toEqual(before)
    expect(session().unknownToServer).toBe(true)
  })

  it.each(['library', 'popup'] as const)(
    'the password opens the copy after a browser restart (%s)',
    async (where) => {
      emptyServer()
      closeBrowser()
      const before = copy()
      openPage(where)

      expect(await screen.findByText(KEPT)).toBeInTheDocument()
      await openWithPassword('not the password')
      expect(
        await screen.findByText(LOCAL_COPY_ERRORS.wrongPassword)
      ).toBeInTheDocument()
      expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()

      await user.clear(screen.getByLabelText('Password'))
      await openWithPassword()
      if (where === 'library') {
        expect(await exportedFile()).toContain(SECRET_URL)
      } else {
        expect(await screen.findByText('Popup is open')).toBeInTheDocument()
        expect(await button('Export…')).toBeInTheDocument()
      }
      expect(copy()).toEqual(before)
      expect(server.received(PASSWORD)).toBe(false)
      expect(server.manifests.size).toBe(0)
    }
  )

  it('opens even if the server never answers', async () => {
    emptyServer()
    closeBrowser()
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...session(),
      unknownToServer: true
    })
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    openPage()
    await openWithPassword()
    expect(await exportedFile()).toContain(SECRET_URL)
  })

  it('everything goes on once the server knows the session again', async () => {
    const original = server
    emptyServer()
    closeBrowser()
    const { unmount } = openPage()
    await screen.findByText(KEPT)
    unmount()

    original.install()
    openPage()
    expect(await button('Unlock')).toBeInTheDocument()
    expect(session().unknownToServer).toBeUndefined()
    expect(copy()).toBeDefined()
  })
})

describe('with a PIN', () => {
  beforeEach(async () => {
    const { userId } = session()
    const keystore = stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
    await setupPin(PIN, keystore, userId!, userId!)
    await setSettings(
      { useCodePin: true, autoLockTimeout: '20min' } as never,
      userId
    )
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...session(),
      expiresAt: Date.now() - 1000
    })
  })

  const typePin = async (pin: string) => {
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(pin)
  }

  it.each(['library', 'popup'] as const)(
    'the PIN opens the copy while the browser runs (%s)',
    async (where) => {
      emptyServer()
      await lockVault()
      const before = copy()
      openPage(where)

      expect(await screen.findByText(KEPT)).toBeInTheDocument()
      await typePin(PIN)
      if (where === 'library') {
        expect(await exportedFile()).toContain(SECRET_URL)
      } else {
        expect(await screen.findByText('Popup is open')).toBeInTheDocument()
      }
      expect(copy()).toEqual(before)
    }
  )

  it('three wrong PINs leave only the password', async () => {
    emptyServer()
    await lockVault()
    openPage()
    for (const left of ['2 attempts', '1 attempt']) {
      await typePin('000000')
      await screen.findByText(new RegExp(`${left} remaining`))
    }
    await typePin('000000')
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
    await openWithPassword()
    expect(await exportedFile()).toContain(SECRET_URL)
  })

  it('the password opens the copy after a browser restart, and it stays open', async () => {
    emptyServer()
    closeBrowser()
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...session(),
      createdAt: Date.now() - 3_600_000
    })
    openPage()
    await openWithPassword()
    await button('Export bookmarks')

    const { lockIfIdle } = await import('@/lib/idleLock')
    await lockIfIdle()
    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeDefined()
  })
})

describe('a server that fell behind but still knows the session', () => {
  /** After a restart of the browser. Sessions of earlier versions need the full form */
  const signIn = async () => {
    await user.type(await screen.findByLabelText('Email or username'), 'sam')
    await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
  }

  it.each([
    [
      'has an older version',
      () => (server.manifests.get('u_sam')!.version = 2)
    ],
    ['lost the vault', () => server.manifests.clear()]
  ])('a sign-in goes on with the copy if it %s', async (_name, fallBehind) => {
    closeBrowser()
    await forgetLoginKey()
    fallBehind()
    const before = copy()
    const uploaded = new Map(server.manifests)
    openPage()
    await signIn()
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(copy()).toEqual(before)
    expect(server.manifests).toEqual(uploaded)
  })

  it.each([
    [
      'has an older version',
      () => (server.manifests.get('u_sam')!.version = 2)
    ],
    ['lost the vault', () => server.manifests.clear()]
  ])(
    'unlocking with the password does too if it %s',
    async (_n, fallBehind) => {
      await lockVault()
      fallBehind()
      const before = copy()
      const uploaded = new Map(server.manifests)
      openPage()
      await user.type(
        await screen.findByLabelText('Password'),
        `${PASSWORD}{Enter}`
      )
      expect(await screen.findByText('Private title')).toBeInTheDocument()
      expect(copy()).toEqual(before)
      expect(server.manifests).toEqual(uploaded)
      expect(server.received(PASSWORD)).toBe(false)
    }
  )

  it.each([
    [
      'has an older version',
      () => (server.manifests.get('u_sam')!.version = 2)
    ],
    ['lost the vault', () => server.manifests.clear()]
  ])('a PIN unlock does too if it %s', async (_name, fallBehind) => {
    const { userId } = session()
    await setupPin(PIN, stored(STORAGE_KEYS.KEYSTORE), userId!, userId!)
    await lockVault()
    fallBehind()
    const before = copy()
    openPage()
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(PIN)
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(copy()).toEqual(before)
  })

  it('a sign-in stops if the account lost its vault key', async () => {
    closeBrowser()
    await forgetLoginKey()
    server.accounts.get('sam')!.wrappedMk = null
    server.manifests.clear()
    const before = copy()
    openPage()
    await signIn()
    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(server.accounts.get('sam')!.wrappedMk).toBeNull()
    expect(server.manifests.size).toBe(0)
    await openWithPassword()
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(copy()).toEqual(before)
  })
})

describe('signing in again', () => {
  beforeEach(() => closeBrowser())

  it('needs no decision if the server only lost the sessions', async () => {
    server.sessions = []
    openPage()
    await screen.findByText(KEPT)
    await signInAgain()

    await waitFor(() => expect(stored(STORAGE_KEYS.KEYSTORE)).toBeDefined())
    await waitFor(() => expect(session().unknownToServer).toBeUndefined())
    expect(copy().version).toBe(3)
  })

  it('stops if the server has an older version of the vault', async () => {
    server.sessions = []
    server.manifests.get('u_sam')!.version = 2
    const before = getChromeStorageSnapshot()
    openPage()
    await screen.findByText(KEPT)
    await signInAgain()

    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(copy()).toEqual(before[STORAGE_KEYS.ENCRYPTED_MANIFEST])
    expect(session().wrappedMk).toBe(
      (before[STORAGE_KEYS.SESSION] as AuthSession).wrappedMk
    )
    expect(server.manifests.get('u_sam')!.version).toBe(2)
    // The copy still opens
    await openWithPassword()
    expect(await exportedFile()).toContain(SECRET_URL)
  })

  it('stops if the account was made again, and uploads nothing over the copy', async () => {
    emptyServer()
    // Made again on another device
    const here = getChromeStorageSnapshot()
    await chrome.storage.local.remove(Object.keys(here))
    await register()
    closeBrowser()
    await chrome.storage.local.set(here)
    const before = copy()
    server.requests = []

    openPage()
    await screen.findByText(KEPT)
    await signInAgain()
    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(copy()).toEqual(before)
    expect(session().userId).toBe('u_sam')
    expect(server.requests.some((r) => r.body.includes('ciphertext'))).toBe(
      false
    )
  })

  it('does not create an account while the copy is undecided', async () => {
    emptyServer()
    const before = copy()
    await expect(register('kim')).rejects.toThrow('Sign-in stopped')
    expect(server.accounts.size).toBe(0)
    expect(copy()).toEqual(before)
  })

  it('asks before it deletes the copy', async () => {
    emptyServer()
    openPage()
    await user.click(await button('Delete this copy…'))
    await user.click(await button('Cancel'))
    expect(copy()).toBeDefined()

    await user.click(await button('Delete this copy…'))
    await user.click(await button('Delete copy'))
    expect(await button(/Create an account/)).toBeInTheDocument()
    expect(copy()).toBeUndefined()
    expect(session()).toBeUndefined()
  })

  it('goes on after changing accounts was interrupted', async () => {
    server.override = (path) =>
      path === '/user/wmk' ? { status: 500, body: {} } : undefined
    await expect(register('kim')).rejects.toBeTruthy()
    expect(session().userId).toBe('u_kim')

    server.override = () => undefined
    closeBrowser()
    openPage()
    await user.type(await screen.findByLabelText('Email or username'), 'kim')
    await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
    expect(
      await screen.findByRole('button', { name: 'Add bookmark' })
    ).toBeInTheDocument()
    expect(session().userId).toBe('u_kim')
  })

  it('still allows changing accounts if the server knows the session', async () => {
    await expect(register('kim')).resolves.toBeUndefined()
    expect(session().userId).toBe('u_kim')
  })
})

describe.each([true, false])('an answer with a code (open: %s)', (isOpen) => {
  it.each(['session_revoked', 'session_expired', 'account_deleted'])(
    '%s still erases the copy',
    async (code) => {
      if (!isOpen) closeBrowser()
      server.endSessions(() => true, code)
      openPage()
      expect(await button('Unlock Vault')).toBeInTheDocument()
      expect(copy()).toBeUndefined()
      expect(session()).toBeUndefined()
      expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
      expect(screen.queryByText(KEPT)).toBeNull()
    }
  )
})

describe('a session that reached its maximum length', () => {
  const NOTICE = /signed in on this device for a long time/
  const tooOld = () => server.endSessions(() => true, 'session_too_old')
  const fillForm = async (login: string) => {
    await user.type(await screen.findByLabelText('Email or username'), login)
    await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
  }

  it.each(['library', 'popup'] as const)(
    'keeps what is open, and goes on after a sign-in (%s)',
    async (where) => {
      const opened = where === 'library' ? 'Private title' : 'Popup is open'
      tooOld()
      const before = copy()
      openPage(where)
      await waitFor(() => {
        expect(screen.getByText(NOTICE)).toBeInTheDocument()
        expect(screen.getByText(opened)).toBeInTheDocument()
      })
      expect(copy()).toEqual(before)

      // The form, not the offer to export the last copy
      await user.click(await button('Sign in again'))
      await fillForm('sam')
      await waitFor(() => expect(session().unknownToServer).toBeUndefined())
      expect(await screen.findByText(opened)).toBeInTheDocument()
      expect(screen.queryByText(NOTICE)).toBeNull()
      expect(session().isTooOld).toBeUndefined()
      expect(copy().version).toBe(before.version)
    }
  )

  it.each(['library', 'popup'] as const)(
    'leads to the sign-in form with a PIN too (%s)',
    async (where) => {
      const { userId } = session()
      const keystore = stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
      await setupPin(PIN, keystore, userId!, userId!)
      await setSettings({ useCodePin: true } as never, userId)
      tooOld()
      openPage(where)
      await user.click(await button('Sign in again'))
      await fillForm('sam')
      await waitFor(() => expect(session().unknownToServer).toBeUndefined())
    }
  )

  it('does not claim that the bookmarks are missing if it could not look', async () => {
    tooOld()
    closeBrowser()
    const before = copy()
    openPage()
    server.override = (path) =>
      path === '/vault/manifest' ? { status: 500, body: {} } : undefined
    await fillForm('sam')
    await waitFor(() => expect(server.paths()).toContain('/auth/logout'))
    expect(screen.queryByText(/Sign-in stopped/)).toBeNull()
    expect(copy()).toEqual(before)
    server.override = () => undefined
  })

  it('keeps a change that only this device has', async () => {
    // Saved here last, while the server was restored from a backup
    server.manifests.get('u_sam')!.version = 2
    tooOld()
    closeBrowser()
    openPage()
    await fillForm('sam')
    // Not replaced without asking: it can be opened and exported first
    expect(await screen.findByText(KEPT)).toBeInTheDocument()
    expect(screen.getByText(/Sign-in stopped/)).toBeInTheDocument()
    await openWithPassword()
    expect(await screen.findByText('Private title')).toBeInTheDocument()
  })

  it('does not let another account replace the copy', async () => {
    await register('kim')
    await saveBookmark()
    await expireToken()
    tooOld()
    closeBrowser()
    const before = copy()
    openPage()
    await fillForm('sam')
    expect(
      await screen.findByText(/bookmarks of another account/)
    ).toBeInTheDocument()
    expect(copy()).toEqual(before)
  })
})
