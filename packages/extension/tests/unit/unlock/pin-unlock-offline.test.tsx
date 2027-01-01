import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const setManifestFromLogin = vi.hoisted(() => vi.fn())

vi.mock('@/api/auth-api', () => ({ fetchRefreshToken: vi.fn() }))
vi.mock('@/api/vault-api', () => ({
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

import { fetchVaultManifest } from '@/api/vault-api'
import { AuthSessionProvider } from '@/components/hooks/providers/useAuthSessionProvider'
import { saveManifestData } from '@/components/hooks/providers/useManifestProvider'
import { useQueryPin } from '@/components/hooks/queries/useQueryPin'
import { STORAGE_KEYS } from '@/lib/constants'
import { setStorageItems } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'
import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  SECRET_URL,
  makeManifestData,
  makeRealKeystore,
  makeSession,
  unlockedVaultStorage
} from '../../helpers/fixtures'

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
      await setStorageItems({
        [STORAGE_KEYS.KEYSTORE]: makeRealKeystore(),
        [STORAGE_KEYS.IS_SOFT_LOCKED]: false
      })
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

    expect(setManifestFromLogin).toHaveBeenCalledWith(data)
    // Back on disk for the next popup and for open tabs
    expect(getChromeStorageSnapshot()[STORAGE_KEYS.MANIFEST]).toEqual(data)
  })

  it('does not use the copy on disk when the server answers with an error', async () => {
    seedChromeStorage(unlockedVaultStorage(makeSession(), makeRealKeystore()))
    await saveManifestData(makeManifestData())
    await lockVault()
    vi.mocked(fetchVaultManifest).mockRejectedValue({ status: 403 })

    const { result } = renderPin()
    await act(async () => {
      await result.current.unlockWithPin.mutateAsync('123456').catch(() => {})
    })

    expect(setManifestFromLogin).not.toHaveBeenCalled()
    expect(
      getChromeStorageSnapshot()[STORAGE_KEYS.KEYSTORE]
    ).toBeUndefined()
  })

  it('locks again when there is no encrypted manifest to fall back on', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession(),
      [STORAGE_KEYS.IS_SOFT_LOCKED]: true
    })

    const { result } = renderPin()
    await act(async () => {
      await result.current.unlockWithPin.mutateAsync('123456').catch(() => {})
    })

    await waitFor(() => expect(result.current.unlockWithPin.isError).toBe(true))
    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.KEYSTORE]).toBeUndefined()
    expect(snapshot[STORAGE_KEYS.IS_SOFT_LOCKED]).toBe(true)
  })
})
