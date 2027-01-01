import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const navigate = vi.hoisted(() => vi.fn())

vi.mock('@/components/hooks/providers/useNavigationProvider', () => ({
  useNavigation: () => ({ setFlash: vi.fn(), navigate })
}))
vi.mock('@/components/hooks/providers/useManifestProvider', () => ({
  useManifest: () => ({ setManifestFromLogin: vi.fn(), clear: vi.fn() })
}))
vi.mock('@/components/hooks/usePopupSize', () => ({ default: () => {} }))
vi.mock('@/components/parts/Header', () => ({ default: () => null }))

import { AuthSessionProvider } from '@/components/hooks/providers/useAuthSessionProvider'
import PinUnlock from '@/components/Screens/PinUnlock'
import { getPinStoreKey } from '@/lib/constants'
import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  TEST_USER_ID,
  lockedVaultStorage,
  makePinStore,
  makeSession
} from '../../helpers/fixtures'

async function logoutFromPinScreen() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthSessionProvider>
        <PinUnlock />
      </AuthSessionProvider>
    </QueryClientProvider>
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Logout' }))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/login'))
}

describe('Logout on the PIN screen', () => {
  const session = makeSession()

  beforeEach(() => {
    seedChromeStorage(lockedVaultStorage(session, makePinStore()))
  })

  it('revokes the server session and clears local data', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) => new Response('{"ok":true}')
    )
    vi.stubGlobal('fetch', fetchMock)

    await logoutFromPinScreen()

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).pathname).toBe('/auth/logout')
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${session.token}`
    })
    // The popup may close right after the click
    expect(init.keepalive).toBe(true)
    expect(Object.keys(getChromeStorageSnapshot())).toEqual([
      getPinStoreKey(TEST_USER_ID)
    ])
  })

  it('does not wait for a server that never answers', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))

    await logoutFromPinScreen()

    expect(Object.keys(getChromeStorageSnapshot())).toEqual([
      getPinStoreKey(TEST_USER_ID)
    ])
  })

  it('still clears local data when offline', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))

    await logoutFromPinScreen()

    expect(Object.keys(getChromeStorageSnapshot())).toEqual([
      getPinStoreKey(TEST_USER_ID)
    ])
  })
})
