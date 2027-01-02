import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { STORAGE_KEYS } from '@/lib/constants'
import { decryptManifest, encryptManifest } from '@/lib/manifest'
import { clearStorageItem, setStorageItem } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'
import { lockVault } from '@/lib/vaultLock'

import { authenticate, openPage, PASSWORD, PIN } from '../../helpers/app'
import { closeBrowser } from '../../helpers/chrome-storage'
import { expectConsoleError } from '../../helpers/console'
import { addPin, session } from '../../helpers/device'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { bookmark, manifest } from '../../helpers/manifest'

// These need browser APIs that the tests do not have
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))
vi.mock('@/components/Screens/Bookmark', () => ({
  default: () => <p>Popup is open</p>
}))

const UNREADABLE = /replaced by something that cannot be opened/

const withItems = (...ids: string[]) =>
  manifest({ items: ids.map((id) => bookmark(id)) })

const user = userEvent.setup()
let server: FakeAuthServer

/** A new account with a first version that is empty, then one for each manifest */
const registerAndSave = (...versions: ManifestV1[]) =>
  authenticate('register', {}, versions)

const overwriteWithJunk = (times = 1) => {
  for (let i = 0; i < times; i++) {
    server.overwrite('u_sam', { nonce: btoa(`junk ${i}`), ciphertext: 'AAAA' })
  }
}
const onServer = async () =>
  (await decryptManifest(server.manifests.get('u_sam')!)).items
    .map(({ id }) => id)
    .sort()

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

beforeEach(() => {
  server = new FakeAuthServer().install()
})

describe('Settings, History', () => {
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

  it('offers to try again if the server does not answer', async () => {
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
    expectConsoleError(/^Failed to load the manifest: ManifestDecryptionError/)
    await registerAndSave(withItems('a', 'b'))
    overwriteWithJunk(30)
    server.endSessions(() => true)
    closeBrowser()
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
    await clearStorageItem(STORAGE_KEYS.SESSION)
  }

  it('a new sign-in leads to the repair', async () => {
    await attack()
    openPage(<App />)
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

  it('the next page to open leads to the repair too, as does the popup', async () => {
    await attack()
    const first = openPage(<App />)
    await signIn()
    await screen.findByText(UNREADABLE)
    first.unmount()

    const second = openPage(<App />)
    expect(await screen.findByText('Earlier versions')).toBeInTheDocument()
    second.unmount()

    openPage(<Root />)
    await user.click(await button('Repair'))
    await waitFor(() => expect(screen.queryByText(UNREADABLE)).toBeNull())
    expect(await onServer()).toEqual(['a', 'b'])
  })

  it('a device that was locked goes on with its copy', async () => {
    await registerAndSave(withItems('a', 'b'))
    await addPin(PIN)
    await lockVault()
    overwriteWithJunk()
    openPage(<App />)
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
    openPage(<App />)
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
    'after %i saves of others, %s still shows what only this device has',
    async (saves, way) => {
      await goBack(saves)
      closeBrowser()
      if (way === 'a sign-in') {
        // As an earlier version stored the session
        await setStorageItem(STORAGE_KEYS.SESSION, {
          ...session(),
          hasLoginKey: undefined
        })
      }
      openPage(<App />)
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
      } else {
        // Both have a version 3: the copy is shown, and merged by the next save
        expect(await onServer()).toEqual(['a', 'other'])
      }
    }
  )

  it('unlocking with the PIN merges it too', async () => {
    await goBack(3)
    await addPin(PIN)
    await lockVault()
    openPage(<App />)
    await user.click(await screen.findByLabelText('PIN digit 1 of 6'))
    await user.keyboard(PIN)
    expect(await screen.findByText('newer')).toBeInTheDocument()
    expect(screen.getByText('other')).toBeInTheDocument()
    expect(await onServer()).toEqual(['a', 'newer', 'other'])
  })
})
