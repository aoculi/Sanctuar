import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthSessionProvider } from '@/components/hooks/providers/useAuthSessionProvider'
import {
  ManifestProvider,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import App from '@/components/Screens/App'
import Root from '@/components/Screens/Root'
import { reportConnection } from '@/lib/connection'
import { STORAGE_KEYS } from '@/lib/constants'
import { decryptManifest, encryptManifest } from '@/lib/manifest'

import { getChromeStorageSnapshot } from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { bookmark, manifest } from '../../helpers/manifest'

const MANIFEST = '/vault/manifest'
const PENDING = STORAGE_KEYS.PENDING_SAVE

const user = userEvent.setup({ pointerEventsCheck: 0 })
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

const openLibrary = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>
  )

const titles = async () =>
  (await decryptManifest(server.manifests.get('u_sam')!)).items
    .map(({ title }) => title)
    .sort()
const stored = (key: string) => getChromeStorageSnapshot()[key]

/** The next save arrives, or not; either way nothing answers until `reconnect` */
function disconnect({ afterSave }: { afterSave: boolean }) {
  let isSent = !afterSave
  server.override = (path, body) => {
    if (path === MANIFEST && body?.ciphertext && !isSent) {
      isSent = true
      return 'lost'
    }
    return 'offline'
  }
}
const reconnect = () => {
  server.override = () => undefined
  act(() => void window.dispatchEvent(new Event('online')))
}

async function typeBookmark(title: string) {
  await user.click(
    (await screen.findAllByRole('button', { name: 'Add bookmark' }))[0]!
  )
  await user.type(await screen.findByLabelText('Title'), title)
  await user.type(screen.getByLabelText('URL'), `https://${title}.example`)
}
const pressSave = () => user.click(screen.getByRole('button', { name: 'Save' }))

/** The server has `new`, but the copy on this device does not */
async function closeTooEarly() {
  const body = await encryptManifest(
    manifest({
      items: [bookmark('a', { title: 'a' }), bookmark('new', { title: 'new' })]
    }),
    0
  )
  server.overwrite('u_sam', body)
  const { version, nonce } = server.manifests.get('u_sam')!
  await chrome.storage.local.set({
    [PENDING]: { version, nonce, sentAt: Date.now() }
  })
}
const rows = () =>
  [...document.querySelectorAll('[data-bookmark-row] a')].map(
    (row) => row.textContent
  )

beforeEach(async () => {
  reportConnection(true)
  // The menu shows the version
  Object.assign(chrome.runtime, { getManifest: () => ({ version: '1' }) })
  server = new FakeAuthServer().install()
  const { result, unmount } = renderHook(
    () => ({ auth: useQueryAuth(), vault: useManifest() }),
    { wrapper }
  )
  await act(() =>
    result.current.auth.register.mutateAsync({
      login: 'sam',
      password: 'copper violin marsh'
    })
  )
  await waitFor(() => expect(result.current.vault.manifest).not.toBeNull())
  await act(() =>
    result.current.vault.save(manifest({ items: [bookmark('a')] }))
  )
  unmount()
})
afterEach(cleanup)

describe('a bookmark whose save gets no answer', () => {
  it.each([true, false])(
    'is saved once when sent again (had arrived: %s)',
    async (afterSave) => {
      openLibrary()
      await typeBookmark('new')
      disconnect({ afterSave })
      await pressSave()
      await screen.findByText(/may or may not be saved/)
      expect(screen.queryByText(/failed/i)).toBeNull()
      expect(screen.getByText(/The server does not answer/)).toBeVisible()
      expect(screen.getByLabelText('Title')).toHaveValue('new')

      // Still no connection: nothing is sent blindly
      await pressSave()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
      )

      server.override = () => undefined
      await pressSave()
      await screen.findByText('Bookmark saved')
      expect(await titles()).toEqual(['a', 'new'])
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(screen.getByText('new')).toBeInTheDocument()
      expect(stored(PENDING)).toBeUndefined()
    }
  )

  it('shows up once the server answers again, if it had arrived', async () => {
    openLibrary()
    await typeBookmark('new')
    disconnect({ afterSave: true })
    await pressSave()
    await screen.findByText(/may or may not be saved/)

    reconnect()
    await screen.findByText('Your last change was saved after all.')
    expect(screen.queryByText(/The server does not answer/)).toBeNull()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-bookmark-row]')).toHaveLength(2)
    )
    // The form is still open. Saving it again asks first, as it is there now
    await pressSave()
    await screen.findByText('You already saved this page')
  })

  it('is not sent by the check, which says that it is missing', async () => {
    openLibrary()
    await typeBookmark('new')
    disconnect({ afterSave: false })
    await pressSave()
    await screen.findByText(/may or may not be saved/)

    reconnect()
    await screen.findByText(/was not saved. Please make it again/)
    expect(await titles()).toEqual(['a'])
    await pressSave()
    await screen.findByText('Bookmark saved')
    expect(await titles()).toEqual(['a', 'new'])
  })
})

describe('a page closed before its save was confirmed', () => {
  it('is made up for when the next one opens', async () => {
    await closeTooEarly()
    openLibrary()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await waitFor(() => expect(stored(PENDING)).toBeUndefined())
  })

  it('also if the server can only be reached later', async () => {
    await closeTooEarly()
    server.override = () => 'offline'
    openLibrary()
    await waitFor(() => expect(rows()).toHaveLength(1))

    server.override = () => undefined
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(rows()).toHaveLength(2))
  })

  it('leaves alone what another page is still sending', async () => {
    const { version } = server.manifests.get('u_sam')!
    const sending = { version: version + 1, nonce: 'x', sentAt: Date.now() }
    await chrome.storage.local.set({ [PENDING]: sending })
    openLibrary()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(stored(PENDING)).toEqual(sending)
    expect(screen.queryByText(/not saved/)).toBeNull()
  })
})

/** In the popup, a new bookmark that is not for the page in the tab */
async function typeInPopup(title: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Root />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole('button', { name: 'Menu' }))
  await user.click(
    await screen.findByRole('menuitem', { name: 'New blank bookmark' })
  )
  await user.type(
    await screen.findByLabelText('URL'),
    `https://${title}.example`
  )
  await user.type(screen.getByLabelText('Title'), title)
}

it('the popup then edits what it had saved, and adds no second one', async () => {
  await typeInPopup('new')
  disconnect({ afterSave: true })
  await user.click(screen.getByRole('button', { name: 'Create' }))
  await screen.findByText(/may or may not be saved/)

  server.override = () => undefined
  await user.type(screen.getByLabelText('Title'), 'er')
  await user.click(screen.getByRole('button', { name: 'Create' }))
  await screen.findByText(/An earlier change was saved after all/)
  expect(screen.getByLabelText('Title')).toHaveValue('newer')

  await user.click(await screen.findByRole('button', { name: 'Save' }))
  await screen.findByText('Bookmark updated')
  expect(await titles()).toEqual(['a', 'newer'])
})

describe('a popup that did not know that the page was saved already', () => {
  const seeQuestion = async () => {
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await screen.findByText('You already saved this page')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Title')).toHaveValue('new')
  }

  it('asks at the next click, if that was its own last save', async () => {
    await closeTooEarly()
    server.override = () => 'offline'
    await typeInPopup('new')
    server.override = () => undefined
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await screen.findByText(/An earlier change was saved after all/)
    await seeQuestion()
    expect(await titles()).toEqual(['a', 'new'])
  })

  it('asks if the connection came back by itself', async () => {
    await closeTooEarly()
    server.override = () => 'offline'
    await typeInPopup('new')
    act(() => void window.dispatchEvent(new Event('offline')))
    await screen.findByText(/does not answer/)
    reconnect()
    await screen.findByText('Your last change was saved after all.')
    await seeQuestion()
    expect(await titles()).toEqual(['a', 'new'])
  })

  it('leaves the bookmark of another device as it is', async () => {
    const phone = bookmark('new', { title: 'From phone', note: 'A note' })
    server.overwrite(
      'u_sam',
      await encryptManifest(manifest({ items: [bookmark('a'), phone] }), 0)
    )
    const { version } = server.manifests.get('u_sam')!
    const marker = { version, nonce: 'other', sentAt: Date.now() }
    await chrome.storage.local.set({ [PENDING]: marker })
    server.override = () => 'offline'
    await typeInPopup('new')
    server.override = () => undefined
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await screen.findByText(/this was not sent/)
    await seeQuestion()
    const { items } = await decryptManifest(server.manifests.get('u_sam')!)
    expect(items).toContainEqual(phone)
    expect(items).toHaveLength(2)
  })
})

it('does not save twice if the server first answers with an error', async () => {
  openLibrary()
  await typeBookmark('new')
  disconnect({ afterSave: true })
  await pressSave()
  await screen.findByText(/may or may not be saved/)
  server.override = (path) =>
    path === MANIFEST ? { status: 500, body: { error: 'Oops' } } : undefined
  await pressSave()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  )
  server.override = () => undefined
  await pressSave()
  await screen.findByText('Bookmark saved')
  expect(await titles()).toEqual(['a', 'new'])
})

it('does not take the save of another page for its own', async () => {
  openLibrary()
  await typeBookmark('new')
  const popup = await encryptManifest(
    manifest({ items: [bookmark('a'), bookmark('popup')] }),
    0
  )
  // Nothing gets an answer, and the save of the popup arrives first
  let hasArrived = false
  server.override = (path, body) => {
    if (path === MANIFEST && body?.ciphertext && !hasArrived) {
      hasArrived = true
      server.overwrite('u_sam', popup)
      const { version, nonce } = server.manifests.get('u_sam')!
      const marker = { version, nonce, sentAt: Date.now() }
      void chrome.storage.local.set({ [PENDING]: marker })
    }
    return 'offline'
  }
  await pressSave()
  await screen.findByText(/may or may not be saved/)

  server.override = () => undefined
  await pressSave()
  await screen.findByText(/this was not sent/)
  expect(screen.getByLabelText('Title')).toHaveValue('new')
  await pressSave()
  await screen.findByText('Bookmark saved')
  expect(await titles()).toEqual(['a', 'new', 'popup'])
})

it('does not say that what was typed after a lost answer is saved', async () => {
  openLibrary()
  await user.click(await screen.findByTitle('Edit'))
  const title = await screen.findByLabelText('Title')
  await user.type(title, '1')
  disconnect({ afterSave: true })
  await pressSave()
  await screen.findByText(/may or may not be saved/)

  await user.type(title, '2')
  await pressSave()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  )
  server.override = () => undefined
  await pressSave()
  await screen.findByText(/so this one was not sent/)
  expect(title).toHaveValue('a12')
  await pressSave()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await titles()).toEqual(['a12'])
})

it('shows the copy it has if the server is too slow, and then what it gets', async () => {
  await closeTooEarly()
  const fetchNow = server.fetch
  let answer = () => {}
  const isSlow = new Promise<void>((resolve) => (answer = resolve))
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (input.endsWith(MANIFEST)) await isSlow
    return fetchNow(input, init)
  })
  openLibrary()
  await waitFor(() => expect(rows()).toHaveLength(1), { timeout: 7000 })
  answer()
  await waitFor(() => expect(rows()).toHaveLength(2))
}, 12_000)

it('says that the browser is offline only if the server is out of reach', async () => {
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  openLibrary()
  await screen.findByText('a')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(screen.queryByText(/You are offline/)).toBeNull()

  server.override = () => 'offline'
  act(() => void window.dispatchEvent(new Event('offline')))
  await screen.findByText(/You are offline/)

  onLine.mockReturnValue(true)
  server.override = () => undefined
  act(() => void window.dispatchEvent(new Event('online')))
  await waitFor(() => expect(screen.queryByText(/You are offline/)).toBeNull())
  onLine.mockRestore()
})

it('shows that a save is on its way, but only if it takes a moment', async () => {
  openLibrary()
  await typeBookmark('new')
  let answer = () => {}
  const fetchNow = server.fetch
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (init.method === 'PUT') {
      await new Promise<void>((resolve) => (answer = resolve))
    }
    return fetchNow(input, init)
  })
  await pressSave()
  expect(screen.queryByText('Saving…')).toBeNull()
  await screen.findByText('Saving…')
  answer()
  await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull())
  expect(await titles()).toEqual(['a', 'new'])
})
