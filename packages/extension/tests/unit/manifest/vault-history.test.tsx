import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within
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
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { decryptManifest, encryptManifest } from '@/lib/manifest'
import { setupPin } from '@/lib/pin'
import { clearStorageItem, setStorageItem } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'
import type { KeystoreData } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

import {
  closeBrowser,
  getChromeStorageSnapshot
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { bookmark, manifest } from '../../helpers/manifest'

const PASSWORD = 'copper violin marsh'
const PIN = '493817'
const UNREADABLE = /replaced by something that cannot be opened/

const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const userId = () => stored<AuthSession>(STORAGE_KEYS.SESSION).userId!
const withItems = (...ids: string[]) =>
  manifest({ items: ids.map((id) => bookmark(id)) })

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

/** A new account with a first version that is empty, then one for each manifest */
async function registerAndSave(...versions: ManifestV1[]) {
  const { result, unmount } = renderHook(
    () => ({ auth: useQueryAuth(), vault: useManifest() }),
    { wrapper }
  )
  await act(() =>
    result.current.auth.register.mutateAsync({
      login: 'sam',
      password: PASSWORD
    })
  )
  for (const version of versions) {
    await waitFor(() => expect(result.current.vault.manifest).not.toBeNull())
    await act(() => result.current.vault.save(version))
  }
  unmount()
}

const overwriteWithJunk = (times = 1) => {
  for (let i = 0; i < times; i++) {
    server.overwrite('u_sam', { nonce: btoa(`junk ${i}`), ciphertext: 'AAAA' })
  }
}
const onServer = async () =>
  (await decryptManifest(server.manifests.get('u_sam')!)).items
    .map(({ id }) => id)
    .sort()

const openPage = (page = <App />) =>
  render(
    <QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>
  )
const button = (name: string | RegExp) => screen.findByRole('button', { name })

async function signIn() {
  await user.type(await screen.findByLabelText('Email or username'), 'sam')
  await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
}

async function openHistory() {
  openPage(<App initialRoute='/settings' />)
  // Radix switches tabs on mouse down
  await user.click(await screen.findByRole('tab', { name: 'History' }))
  await screen.findByText('Earlier versions')
}
const versions = () => screen.findAllByRole('listitem')

async function restoreNth(index: number) {
  const row = within((await versions())[index])
  await user.click(row.getByRole('button', { name: /^Restore/ }))
  return within(await screen.findByRole('dialog'))
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server = new FakeAuthServer().install()
})

describe('Settings, History', () => {
  it('shows what a version has, restores it, and can undo that', async () => {
    await registerAndSave(withItems('a', 'b'), withItems('b', 'c'))
    await openHistory()
    expect(await versions()).toHaveLength(2)
    expect(
      screen.getByText('Now: 2 bookmarks, 0 collections, 0 tags')
    ).toBeInTheDocument()

    await user.click((await screen.findAllByText('Show contents'))[1])
    expect(
      await screen.findByText('0 bookmarks, 0 collections, 0 tags')
    ).toBeInTheDocument()

    let dialog = await restoreNth(0)
    expect(
      dialog.getByText(
        /1 bookmark will come back. 1 bookmark that you have now/
      )
    ).toBeInTheDocument()
    expect(await onServer()).toEqual(['b', 'c'])
    await user.click(dialog.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText(/^Restored the version/)).toBeInTheDocument()
    expect(await onServer()).toEqual(['a', 'b'])

    await waitFor(async () => expect(await versions()).toHaveLength(3))
    dialog = await restoreNth(0)
    await user.click(dialog.getByRole('button', { name: 'Restore' }))
    await waitFor(async () => expect(await onServer()).toEqual(['b', 'c']))
    expect(server.manifests.get('u_sam')!.version).toBe(5)
  })

  it('restores nothing when cancelled', async () => {
    await registerAndSave(withItems('a'))
    await openHistory()
    const dialog = await restoreNth(0)
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(server.manifests.get('u_sam')!.version).toBe(2)
  })

  it('marks versions that do not open', async () => {
    await registerAndSave()
    overwriteWithJunk()
    server.overwrite('u_sam', await encryptManifest(withItems('a'), 3))
    await openHistory()
    const [junk] = await versions()
    await user.click(within(junk).getByRole('button', { name: /^Restore/ }))
    expect(
      await within(junk).findByText('Cannot be opened with your key.')
    ).toBeInTheDocument()
    expect(within(junk).queryByRole('button')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so if there is nothing, or if the server cannot do this', async () => {
    await registerAndSave()
    server.override = (path) =>
      path === '/vault/history' ? 'offline' : undefined
    await openHistory()
    expect(
      await screen.findByText('Could not load the earlier versions.')
    ).toBeInTheDocument()

    server.override = () => undefined
    await user.click(await button('Try again'))
    expect(
      await screen.findByText(/no earlier versions yet/)
    ).toBeInTheDocument()
  })

  it('works with a server from before the history', async () => {
    server.history = null
    await registerAndSave(withItems('a'))
    await openHistory()
    expect(await screen.findByText(/does not keep earlier/)).toBeInTheDocument()
    expect(await onServer()).toEqual(['a'])
  })
})

describe('after a stolen session overwrote the vault', () => {
  /** Overwritten, and every device signed out, so that they erased their copies */
  async function attack() {
    await registerAndSave(withItems('a', 'b'))
    overwriteWithJunk(30)
    server.endSessions(() => true)
    closeBrowser()
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
    await clearStorageItem(STORAGE_KEYS.SESSION)
  }

  it('a new sign-in leads to the repair', async () => {
    await attack()
    openPage()
    await signIn()
    expect(await screen.findByText(UNREADABLE)).toBeInTheDocument()
    expect(await screen.findByText('Earlier versions')).toBeInTheDocument()

    await user.click(await button('Repair'))
    expect(
      await screen.findByText('Your vault is repaired, with 2 bookmarks.')
    ).toBeInTheDocument()
    expect(await screen.findByText('a')).toBeInTheDocument()
    expect(screen.queryByText(UNREADABLE)).toBeNull()
    expect(await onServer()).toEqual(['a', 'b'])
  })

  it('a page opened later leads there too, as does the popup', async () => {
    await attack()
    const first = openPage()
    await signIn()
    await screen.findByText(UNREADABLE)
    first.unmount()

    const second = openPage()
    expect(await screen.findByText('Earlier versions')).toBeInTheDocument()
    second.unmount()

    openPage(<Root />)
    await user.click(await button('Repair'))
    await waitFor(() => expect(screen.queryByText(UNREADABLE)).toBeNull())
    expect(await onServer()).toEqual(['a', 'b'])
  })

  it('a device that was locked goes on with its copy', async () => {
    await registerAndSave(withItems('a', 'b'))
    const keystore = stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
    await setupPin(PIN, keystore, userId(), userId())
    await lockVault()
    overwriteWithJunk()
    openPage()
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(PIN)

    expect(await screen.findByText('a')).toBeInTheDocument()
    expect(screen.getByText(UNREADABLE)).toBeInTheDocument()
    server.history = []
    await user.click(await button('Repair'))
    await waitFor(() => expect(screen.queryByText(UNREADABLE)).toBeNull())
    expect(await onServer()).toEqual(['a', 'b'])
  })

  it('says so if there is nothing to repair it with', async () => {
    await attack()
    server.history = null
    openPage()
    await signIn()
    await user.click(await button('Repair'))
    expect(
      await screen.findByText(/no version of your vault that can be opened/)
    ).toBeInTheDocument()
    expect(screen.getByText(UNREADABLE)).toBeInTheDocument()
  })
})

describe('after the server went back to a backup', () => {
  /** The backup has version 2; this device has version 3, and others have saved */
  async function goBack(saves: number) {
    await registerAndSave(withItems('a'), withItems('a', 'newer'))
    const [empty, backup] = server.history!
    server.history = [empty]
    server.manifests.set('u_sam', backup)
    for (let i = 1; i <= saves; i++) {
      server.overwrite(
        'u_sam',
        await encryptManifest(withItems('a', 'other'), 0)
      )
    }
  }

  it.each([
    [1, 'a sign-in'],
    [2, 'a sign-in'],
    [5, 'a sign-in'],
    [1, 'the password alone'],
    [5, 'the password alone']
  ])(
    'after %i saves of others, %s merges what only this device has',
    async (saves, way) => {
      await goBack(saves)
      closeBrowser()
      if (way === 'a sign-in') {
        // As an earlier version stored the session
        await setStorageItem(STORAGE_KEYS.SESSION, {
          ...stored<AuthSession>(STORAGE_KEYS.SESSION),
          hasLoginKey: undefined
        })
      }
      openPage()
      if (way === 'a sign-in') await signIn()
      else {
        await user.type(
          await screen.findByLabelText('Password'),
          `${PASSWORD}{Enter}`
        )
      }
      expect(await screen.findByText('newer')).toBeInTheDocument()
      if (saves > 1) {
        expect(screen.getByText('other')).toBeInTheDocument()
        expect(await onServer()).toEqual(['a', 'newer', 'other'])
      }
    }
  )

  it('a PIN unlock does too', async () => {
    await goBack(3)
    const keystore = stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
    await setupPin(PIN, keystore, userId(), userId())
    await lockVault()
    openPage()
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(PIN)
    expect(await screen.findByText('newer')).toBeInTheDocument()
    expect(screen.getByText('other')).toBeInTheDocument()
    expect(await onServer()).toEqual(['a', 'newer', 'other'])
  })
})
