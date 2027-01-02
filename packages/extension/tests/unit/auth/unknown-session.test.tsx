import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { saveManifestData } from '@/components/hooks/providers/useManifestProvider'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { LOCAL_COPY_ERRORS } from '@/lib/localCopy'
import { encryptManifest } from '@/lib/manifest'
import { setSettings, setStorageItem } from '@/lib/storage'
import { lockVault } from '@/lib/vaultLock'

import { authenticate, openPage, PASSWORD, PIN } from '../../helpers/app'
import {
  closeBrowser,
  getChromeStorageSnapshot
} from '../../helpers/chrome-storage'
import {
  addPin,
  keystore,
  localCopy,
  session,
  stored
} from '../../helpers/device'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makeManifestData, SECRET_URL } from '../../helpers/fixtures'

// These need browser APIs that the tests do not have
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))
vi.mock('@/components/Screens/Bookmark', () => ({
  default: () => <p>Popup is open</p>
}))

const KEPT = 'Your bookmarks are still here'

const user = userEvent.setup()
let server: FakeAuthServer

const register = (login = 'sam') => authenticate('register', { login })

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

const open = (where: 'library' | 'popup' = 'library') =>
  openPage(where === 'library' ? <App /> : <Root />)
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
  server = new FakeAuthServer().install()
  await register()
  await saveBookmark()
  await expireToken()
})

describe('without a PIN', () => {
  it('an open vault stays open and can be exported', async () => {
    emptyServer()
    const before = localCopy()
    open()

    expect(
      await screen.findByText(/server does not know this session/)
    ).toBeInTheDocument()
    expect(await exportedFile()).toContain(SECRET_URL)
    expect(localCopy()).toEqual(before)
    expect(session().unknownToServer).toBe(true)
  })

  it.each(['library', 'popup'] as const)(
    'the password opens the copy after a browser restart (%s)',
    async (where) => {
      emptyServer()
      closeBrowser()
      const before = localCopy()
      open(where)

      expect(await screen.findByText(KEPT)).toBeInTheDocument()
      await openWithPassword('not the password')
      expect(
        await screen.findByText(LOCAL_COPY_ERRORS.wrongPassword)
      ).toBeInTheDocument()
      expect(keystore()).toBeUndefined()

      await user.clear(screen.getByLabelText('Password'))
      await openWithPassword()
      if (where === 'library') {
        expect(await exportedFile()).toContain(SECRET_URL)
      } else {
        expect(await screen.findByText('Popup is open')).toBeInTheDocument()
        expect(await button('Export…')).toBeInTheDocument()
      }
      expect(localCopy()).toEqual(before)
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
    open()
    await openWithPassword()
    expect(await exportedFile()).toContain(SECRET_URL)
  })

  it('everything goes on once the server knows the session again', async () => {
    const original = server
    emptyServer()
    closeBrowser()
    const { unmount } = open()
    await screen.findByText(KEPT)
    unmount()

    original.install()
    open()
    expect(await button('Unlock')).toBeInTheDocument()
    expect(session().unknownToServer).toBeUndefined()
    expect(localCopy()).toBeDefined()
  })
})

describe('with a PIN', () => {
  beforeEach(async () => {
    await addPin(PIN)
    await setSettings(
      { useCodePin: true, autoLockTimeout: '20min' } as never,
      session().userId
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
      const before = localCopy()
      open(where)

      expect(await screen.findByText(KEPT)).toBeInTheDocument()
      await typePin(PIN)
      if (where === 'library') {
        expect(await exportedFile()).toContain(SECRET_URL)
      } else {
        expect(await screen.findByText('Popup is open')).toBeInTheDocument()
      }
      expect(localCopy()).toEqual(before)
    }
  )

  it('three wrong PINs leave only the password', async () => {
    emptyServer()
    await lockVault()
    open()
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
    open()
    await openWithPassword()
    await button('Export bookmarks')

    const { lockIfIdle } = await import('@/lib/idleLock')
    await lockIfIdle()
    expect(keystore()).toBeDefined()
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
    const before = localCopy()
    const uploaded = new Map(server.manifests)
    open()
    await signIn()
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(localCopy()).toEqual(before)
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
      const before = localCopy()
      const uploaded = new Map(server.manifests)
      open()
      await user.type(
        await screen.findByLabelText('Password'),
        `${PASSWORD}{Enter}`
      )
      expect(await screen.findByText('Private title')).toBeInTheDocument()
      expect(localCopy()).toEqual(before)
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
    await addPin(PIN)
    await lockVault()
    fallBehind()
    const before = localCopy()
    open()
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(PIN)
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(localCopy()).toEqual(before)
  })

  it('a sign-in stops if the account lost its vault key', async () => {
    closeBrowser()
    await forgetLoginKey()
    server.accounts.get('sam')!.wrappedMk = null
    server.manifests.clear()
    const before = localCopy()
    open()
    await signIn()
    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(server.accounts.get('sam')!.wrappedMk).toBeNull()
    expect(server.manifests.size).toBe(0)
    await openWithPassword()
    expect(await screen.findByText('Private title')).toBeInTheDocument()
    expect(localCopy()).toEqual(before)
  })
})

describe('signing in again', () => {
  beforeEach(() => closeBrowser())

  it('needs no decision if the server only lost the sessions', async () => {
    server.sessions = []
    open()
    await screen.findByText(KEPT)
    await signInAgain()

    await waitFor(() => expect(keystore()).toBeDefined())
    await waitFor(() => expect(session().unknownToServer).toBeUndefined())
    expect(localCopy().version).toBe(3)
  })

  it('stops if the server has an older version of the vault', async () => {
    server.sessions = []
    server.manifests.get('u_sam')!.version = 2
    const before = getChromeStorageSnapshot()
    open()
    await screen.findByText(KEPT)
    await signInAgain()

    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(localCopy()).toEqual(before[STORAGE_KEYS.ENCRYPTED_MANIFEST])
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
    const before = localCopy()
    server.requests = []

    open()
    await screen.findByText(KEPT)
    await signInAgain()
    expect(await screen.findByText(/Sign-in stopped/)).toBeInTheDocument()
    expect(localCopy()).toEqual(before)
    expect(session().userId).toBe('u_sam')
    expect(server.requests.some((r) => r.body.includes('ciphertext'))).toBe(
      false
    )
  })

  it('does not create an account while the copy is undecided', async () => {
    emptyServer()
    const before = localCopy()
    await expect(register('kim')).rejects.toThrow('Sign-in stopped')
    expect(server.accounts.size).toBe(0)
    expect(localCopy()).toEqual(before)
  })

  it('asks before it deletes the copy', async () => {
    emptyServer()
    open()
    await user.click(await button('Delete this copy…'))
    await user.click(await button('Cancel'))
    expect(localCopy()).toBeDefined()

    await user.click(await button('Delete this copy…'))
    await user.click(await button('Delete copy'))
    expect(await button(/Create an account/)).toBeInTheDocument()
    expect(localCopy()).toBeUndefined()
    expect(session()).toBeUndefined()
  })

  it('goes on after changing accounts was interrupted', async () => {
    server.override = (path) =>
      path === '/user/wmk' ? { status: 500, body: {} } : undefined
    await expect(register('kim')).rejects.toBeTruthy()
    expect(session().userId).toBe('u_kim')

    server.override = () => undefined
    closeBrowser()
    open()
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
      const before = localCopy()
      open(where)
      await waitFor(() => {
        expect(screen.getByText(NOTICE)).toBeInTheDocument()
        expect(screen.getByText(opened)).toBeInTheDocument()
      })
      expect(localCopy()).toEqual(before)

      // The form, not the offer to export the last copy
      await user.click(await button('Sign in again'))
      await fillForm('sam')
      await waitFor(() => expect(session().unknownToServer).toBeUndefined())
      expect(await screen.findByText(opened)).toBeInTheDocument()
      expect(screen.queryByText(NOTICE)).toBeNull()
      expect(session().isTooOld).toBeUndefined()
      expect(localCopy().version).toBe(before.version)
    }
  )

  it.each(['library', 'popup'] as const)(
    'leads to the sign-in form with a PIN too (%s)',
    async (where) => {
      await addPin(PIN)
      await setSettings({ useCodePin: true } as never, session().userId)
      tooOld()
      open(where)
      await user.click(await button('Sign in again'))
      await fillForm('sam')
      await waitFor(() => expect(session().unknownToServer).toBeUndefined())
    }
  )

  it('says that the sign-in failed, not that bookmarks are missing, if the vault cannot be read', async () => {
    tooOld()
    closeBrowser()
    const before = localCopy()
    open()
    server.override = (path) =>
      path === '/vault/manifest' ? { status: 500, body: {} } : undefined
    await fillForm('sam')
    await waitFor(() => expect(server.paths()).toContain('/auth/logout'))
    expect(screen.queryByText(/Sign-in stopped/)).toBeNull()
    expect(localCopy()).toEqual(before)
    server.override = () => undefined
  })

  it('keeps a change that only this device has', async () => {
    // Saved here last, while the server was restored from a backup
    server.manifests.get('u_sam')!.version = 2
    tooOld()
    closeBrowser()
    open()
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
    const before = localCopy()
    open()
    await fillForm('sam')
    expect(
      await screen.findByText(/bookmarks of another account/)
    ).toBeInTheDocument()
    expect(localCopy()).toEqual(before)
  })
})
