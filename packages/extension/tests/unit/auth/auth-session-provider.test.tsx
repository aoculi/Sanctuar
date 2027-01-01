import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS, getPinStoreKey } from '@/lib/constants'
import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  TEST_USER_ID,
  makeKeystore,
  makeManifestData,
  makePinStore,
  makeSession
} from '../../helpers/fixtures'

vi.mock('@/api/auth-api', () => ({
  fetchRefreshToken: vi.fn()
}))

import { fetchRefreshToken } from '@/api/auth-api'

let clearSession: ReturnType<typeof useAuthSession>['clearSession']

function Probe() {
  const auth = useAuthSession()
  const { isLoading, isAuthenticated, session } = auth
  clearSession = auth.clearSession
  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="authenticated">{String(isAuthenticated)}</span>
      <span data-testid="user">{session.userId ?? ''}</span>
    </div>
  )
}

describe('AuthSessionProvider', () => {
  beforeEach(() => {
    vi.mocked(fetchRefreshToken).mockReset()
  })

  it('loads stored session without refresh when token is still fresh', async () => {
    const now = Date.now()
    const session = makeSession({
      createdAt: now - 30_000,
      expiresAt: now + 60 * 60 * 1000
    })
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: session })

    render(
      <AuthSessionProvider>
        <Probe />
      </AuthSessionProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(screen.getByTestId('user')).toHaveTextContent(session.userId!)
    expect(fetchRefreshToken).toHaveBeenCalledTimes(0)
  })

  it('refreshes expired token on mount', async () => {
    const session = makeSession({
      expiresAt: Date.now() - 1000,
      createdAt: Date.now() - 3_600_000
    })
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: session })
    vi.mocked(fetchRefreshToken).mockResolvedValue({
      token: 'refreshed-token',
      expires_at: Date.now() + 3_600_000,
      created_at: Date.now()
    })

    render(
      <AuthSessionProvider>
        <Probe />
      </AuthSessionProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    })
    expect(fetchRefreshToken).toHaveBeenCalledOnce()
  })

  describe('what stays on disk', () => {
    const encrypted = { version: 3, nonce: 'bg==', ciphertext: 'Yw==', etag: 'e' }
    const pinKey = getPinStoreKey(TEST_USER_ID)

    function seedUnlocked(session = makeSession()) {
      seedChromeStorage({
        [STORAGE_KEYS.SESSION]: session,
        [STORAGE_KEYS.KEYSTORE]: makeKeystore(),
        [STORAGE_KEYS.ENCRYPTED_MANIFEST]: encrypted,
        [STORAGE_KEYS.LAST_COLLECTION]: 'c1',
        [pinKey]: makePinStore()
      })
    }

    async function renderLoaded() {
      render(
        <AuthSessionProvider>
          <Probe />
        </AuthSessionProvider>
      )
      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
    }

    it('soft lock keeps only the session, PIN store and encrypted manifest', async () => {
      seedUnlocked()
      await renderLoaded()

      await act(() => clearSession('soft'))

      const snapshot = getChromeStorageSnapshot()
      expect(snapshot[STORAGE_KEYS.KEYSTORE]).toBeUndefined()
      expect(snapshot[STORAGE_KEYS.SESSION]).toBeDefined()
      expect(snapshot[STORAGE_KEYS.ENCRYPTED_MANIFEST]).toEqual(encrypted)
    })

    it('logout keeps only the PIN store', async () => {
      seedUnlocked()
      await renderLoaded()

      await act(() => clearSession('hard'))

      expect(Object.keys(getChromeStorageSnapshot())).toEqual([pinKey])
    })

    it.each([true, false])(
      'a session refused without a reason leaves everything (PIN: %s)',
      async (hasPin) => {
        seedUnlocked(makeSession({ expiresAt: Date.now() - 1000 }))
        if (!hasPin) await chrome.storage.local.remove(pinKey)
        const before = getChromeStorageSnapshot()
        vi.mocked(fetchRefreshToken).mockRejectedValue({ status: 401 })

        await renderLoaded()

        expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
        expect(getChromeStorageSnapshot()).toEqual(before)
      }
    )

    it('a session unknown to the server with nothing to keep is a logout', async () => {
      seedChromeStorage({
        [STORAGE_KEYS.SESSION]: makeSession({ unknownToServer: true })
      })
      await renderLoaded()
      expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
      expect(getChromeStorageSnapshot()).toEqual({})
    })

    it('removes a key and manifest left without a session', async () => {
      seedUnlocked()
      await chrome.storage.local.remove(STORAGE_KEYS.SESSION)

      await renderLoaded()

      expect(Object.keys(getChromeStorageSnapshot())).toEqual([pinKey])
    })
  })

  describe('when the session changes during the refresh', () => {
    async function renderWithPendingRefresh() {
      const session = makeSession({ expiresAt: Date.now() - 1000 })
      seedChromeStorage({ [STORAGE_KEYS.SESSION]: session })
      let answer!: { resolve: (v: never) => void; reject: (e: unknown) => void }
      vi.mocked(fetchRefreshToken).mockReturnValue(
        new Promise((resolve, reject) => (answer = { resolve, reject }))
      )
      render(
        <AuthSessionProvider>
          <Probe />
        </AuthSessionProvider>
      )
      await waitFor(() => expect(fetchRefreshToken).toHaveBeenCalled())
      return answer
    }

    it('does not undo a logout', async () => {
      const answer = await renderWithPendingRefresh()
      await act(async () => {
        await chrome.storage.local.remove(STORAGE_KEYS.SESSION)
        answer.resolve({ token: 'refreshed', expires_at: 1 } as never)
      })

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
      expect(getChromeStorageSnapshot()).toEqual({})
    })

    it('does not wipe a new login when the old session is rejected', async () => {
      const answer = await renderWithPendingRefresh()
      const newLogin = {
        [STORAGE_KEYS.SESSION]: makeSession({ token: 'new-login' }),
        [STORAGE_KEYS.KEYSTORE]: makeKeystore()
      }
      await act(async () => {
        seedChromeStorage(newLogin)
        answer.reject({ status: 401 })
      })

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
      expect(getChromeStorageSnapshot()).toEqual(newLogin)
    })
  })
})
