import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchRefreshToken } from '@/api/auth-api'
import { fetchVaultManifest } from '@/api/vault-api'
import {
  type AuthSession,
  AuthSessionProvider
} from '@/components/hooks/providers/useAuthSessionProvider'
import { saveManifestData } from '@/components/hooks/providers/useManifestProvider'
import { useQueryPin } from '@/components/hooks/queries/useQueryPin'
import { getPinStoreKey, STORAGE_KEYS } from '@/lib/constants'
import { setStorageItem } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  getDiskSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  makeManifestData,
  makePinStore,
  makeRealKeystore,
  makeSession,
  SECRET_URL,
  TEST_USER_ID,
  unlockedVaultStorage
} from '../../helpers/fixtures'

const setManifestFromLogin = vi.hoisted(() => vi.fn())

vi.mock('@/api/auth-api', () => ({ fetchRefreshToken: vi.fn() }))
vi.mock('@/api/vault-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/vault-api')>()),
  fetchVault: vi.fn(),
  fetchVaultManifest: vi.fn(),
  putVaultManifest: vi.fn()
}))
vi.mock('@/lib/unlock', () => ({ unlockWithPin: vi.fn() }))
vi.mock('@/components/hooks/providers/useNavigationProvider', () => ({
  useNavigation: () => ({ setFlash: vi.fn(), navigate: vi.fn() })
}))
vi.mock(
  '@/components/hooks/providers/useManifestProvider',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useManifest: () => ({ setManifestFromLogin })
  })
)

const OFFLINE = { status: -1, message: 'Network connection failed' }

function renderPin() {
  const queryClient = new QueryClient()
  return renderHook(() => useQueryPin(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>{children}</AuthSessionProvider>
      </QueryClientProvider>
    )
  })
}

describe('PIN unlock while offline', () => {
  beforeEach(() => {
    vi.mocked(unlockWithPin).mockImplementation(async () => {
      await setStorageItem(STORAGE_KEYS.KEYSTORE, makeRealKeystore())
      return { success: true, isFirstUnlock: false }
    })
    vi.mocked(fetchVaultManifest).mockRejectedValue(OFFLINE)
  })

  it('decrypts the manifest kept on disk by the lock', async () => {
    seedChromeStorage(unlockedVaultStorage(makeSession(), makeRealKeystore()))
    const data = makeManifestData()
    await saveManifestData(data)
    await lockVault()
    expect(JSON.stringify(getChromeStorageSnapshot())).not.toContain(SECRET_URL)

    const { result } = renderPin()
    await act(async () => {
      await result.current.unlockWithPin.mutateAsync('123456')
    })

    expect(setManifestFromLogin).toHaveBeenCalledWith(data, {
      isServerUnreadable: false
    })
    expect(JSON.stringify(getDiskSnapshot())).not.toContain(SECRET_URL)
  })

  it('does not use the copy on disk when the server answers with an error', async () => {
    seedChromeStorage(unlockedVaultStorage(makeSession(), makeRealKeystore()))
    await saveManifestData(makeManifestData())
    await lockVault()
    vi.mocked(fetchVaultManifest).mockRejectedValue({ status: 403 })

    const { result } = renderPin()
    await act(() =>
      expect(
        result.current.unlockWithPin.mutateAsync('123456')
      ).rejects.toBeTruthy()
    )

    expect(setManifestFromLogin).not.toHaveBeenCalled()
    expect(getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]).toBeUndefined()
  })

  it('locks again when there is no encrypted manifest to fall back on', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession()
    })

    const { result } = renderPin()
    await act(() =>
      expect(
        result.current.unlockWithPin.mutateAsync('123456')
      ).rejects.toBeTruthy()
    )

    await waitFor(() => expect(result.current.unlockWithPin.isError).toBe(true))
    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.KEYSTORE]).toBeUndefined()
  })
})

describe('PIN unlock with an expired access token', () => {
  const expired = () => makeSession({ expiresAt: Date.now() - 1000 })

  it('refreshes it first, because the PIN needs the server', async () => {
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: expired() })
    vi.mocked(fetchRefreshToken).mockResolvedValue({
      token: 'fresh',
      expires_at: Date.now() + 3_600_000,
      created_at: Date.now()
    })
    let tokenAtUnlock: unknown
    vi.mocked(unlockWithPin).mockImplementation(async () => {
      tokenAtUnlock = (
        getChromeStorageSnapshot()[STORAGE_KEYS.SESSION] as AuthSession
      ).token
      throw new Error('stop here')
    })

    const { result } = renderPin()
    await act(() =>
      expect(
        result.current.unlockWithPin.mutateAsync('123456')
      ).rejects.toBeTruthy()
    )

    expect(tokenAtUnlock).toBe('fresh')
  })

  it('does not try the PIN once the server ended the session', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: expired(),
      [getPinStoreKey(TEST_USER_ID)]: makePinStore()
    })
    vi.mocked(unlockWithPin).mockReset()
    // The API client, mocked here, has erased the copy then
    vi.mocked(fetchRefreshToken).mockRejectedValue({
      status: 401,
      code: 'session_revoked'
    })

    const { result } = renderPin()
    await act(() =>
      expect(
        result.current.unlockWithPin.mutateAsync('123456')
      ).rejects.toBeTruthy()
    )

    expect(unlockWithPin).not.toHaveBeenCalled()
  })
})
