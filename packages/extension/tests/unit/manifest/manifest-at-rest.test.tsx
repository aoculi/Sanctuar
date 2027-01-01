import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/vault-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/vault-api')>()),
  fetchVault: vi.fn(),
  fetchVaultManifest: vi.fn(),
  putVaultManifest: vi.fn()
}))
vi.mock('@/components/hooks/providers/useSettingsProvider', () => ({
  useSettings: () => ({ settings: { showSavedBadge: false }, isLoading: false })
}))
vi.mock('@/components/hooks/providers/useNavigationProvider', () => ({
  useNavigation: () => ({ setFlash: vi.fn(), navigate: vi.fn() })
}))
vi.mock('@/lib/savedBadge', () => ({
  hashUrls: vi.fn(async () => []),
  sendSavedUrls: vi.fn()
}))

import { fetchVaultManifest, putVaultManifest } from '@/api/vault-api'
import {
  ManifestProvider,
  loadEncryptedManifestData,
  loadManifestData,
  saveManifestData,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
import { useQueryVault } from '@/components/hooks/queries/useQueryVault'
import { STORAGE_KEYS } from '@/lib/constants'
import { decryptManifest } from '@/lib/manifest'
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

function seedUnlocked() {
  seedChromeStorage(unlockedVaultStorage(makeSession(), makeRealKeystore()))
}

beforeEach(() => vi.mocked(fetchVaultManifest).mockReset())

describe('saveManifestData', () => {
  it('stores an encrypted copy that decrypts to the same manifest', async () => {
    seedUnlocked()
    const data = makeManifestData()

    await saveManifestData(data)

    const encrypted = await loadEncryptedManifestData()
    expect(encrypted).toMatchObject({ version: 3, etag: 'etag-3' })
    expect(atob(encrypted!.ciphertext)).not.toContain(SECRET_URL)
    expect(await decryptManifest(encrypted!)).toEqual(data.manifest)
  })

  it('writes nothing when the vault is locked', async () => {
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: makeSession() })

    await expect(saveManifestData(makeManifestData())).rejects.toThrow()

    expect(JSON.stringify(getChromeStorageSnapshot())).not.toContain(SECRET_URL)
  })

  it('leaves no encrypted copy behind a logout that lands during the write', async () => {
    seedUnlocked()
    const logoutOnWrite = (changes: Record<string, unknown>) => {
      if (changes[STORAGE_KEYS.ENCRYPTED_MANIFEST]) {
        chrome.storage.onChanged.removeListener(logoutOnWrite)
        chrome.storage.local.remove(STORAGE_KEYS.SESSION)
        chrome.storage.session.remove(STORAGE_KEYS.KEYSTORE)
      }
    }
    chrome.storage.onChanged.addListener(logoutOnWrite)

    await saveManifestData(makeManifestData())

    expect(
      getChromeStorageSnapshot()[STORAGE_KEYS.ENCRYPTED_MANIFEST]
    ).toBeUndefined()
  })

  /** Reject writes while `isFull` holds, as Chrome does at 10 MB */
  function mockQuota(isFull: (items: Record<string, unknown>) => boolean) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const set = chrome.storage.local.set.bind(chrome.storage.local) as (
      items: Record<string, unknown>,
      callback: () => void
    ) => void
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(((
      items: Record<string, unknown>,
      callback: () => void
    ) => {
      if (!isFull(items)) return set(items, callback)
      const runtime = chrome.runtime as { lastError?: { message: string } }
      runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' }
      callback()
      runtime.lastError = undefined
    }) as never)
  }

  it('drops an outdated copy when there is no room for the new one', async () => {
    seedUnlocked()
    seedChromeStorage({ [STORAGE_KEYS.ENCRYPTED_MANIFEST]: { version: 2 } })
    mockQuota((items) => STORAGE_KEYS.ENCRYPTED_MANIFEST in items)

    await saveManifestData(makeManifestData())

    expect(
      getChromeStorageSnapshot()[STORAGE_KEYS.ENCRYPTED_MANIFEST]
    ).toBeUndefined()
  })
})

describe('loadManifestData', () => {
  /** What the server would return for the test manifest */
  async function encryptedOnServer() {
    seedUnlocked()
    await saveManifestData(makeManifestData())
    const encrypted = (await loadEncryptedManifestData())!
    await chrome.storage.local.remove(STORAGE_KEYS.ENCRYPTED_MANIFEST)
    return { ...encrypted, vault_id: 'v', updated_at: 1, etag: 'etag-3' }
  }

  it('opens the copy on disk without the server', async () => {
    seedUnlocked()
    await saveManifestData(makeManifestData())

    expect(await loadManifestData()).toEqual(makeManifestData())
    expect(fetchVaultManifest).not.toHaveBeenCalled()
  })

  it.each([
    ['is missing', undefined],
    [
      'cannot be opened',
      { version: 3, nonce: btoa('n'.repeat(24)), ciphertext: 'YWJj' }
    ]
  ])('asks the server when the copy on disk %s', async (_name, copy) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(fetchVaultManifest).mockResolvedValue(await encryptedOnServer())
    if (copy) seedChromeStorage({ [STORAGE_KEYS.ENCRYPTED_MANIFEST]: copy })

    expect(await loadManifestData()).toEqual(makeManifestData())
    expect(await decryptManifest((await loadEncryptedManifestData())!)).toEqual(
      makeManifestData().manifest
    )
  })

  it('opens nothing while locked', async () => {
    seedUnlocked()
    await saveManifestData(makeManifestData())
    await lockVault()

    expect(await loadManifestData()).toBeNull()
    expect(fetchVaultManifest).not.toHaveBeenCalled()
  })
})

describe('open page when the vault locks', () => {
  async function renderUnlocked() {
    seedUnlocked()
    const data = makeManifestData()
    await saveManifestData(data)
    const queryClient = new QueryClient()
    const { result } = renderHook(() => useManifest(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <ManifestProvider>{children}</ManifestProvider>
        </QueryClientProvider>
      )
    })
    await waitFor(() => expect(result.current.manifest).toEqual(data.manifest))

    const edited = { ...data.manifest, tags: [{ id: 't1', name: 'new' }] }
    const cachedSaves = () =>
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state)
      )
    return { result, edited, cachedSaves }
  }

  const saved = { vault_id: 'v', version: 4, etag: 'etag-4', updated_at: 1 }

  it('forgets the manifest, including the copy React Query keeps', async () => {
    const { result, edited, cachedSaves } = await renderUnlocked()
    vi.mocked(putVaultManifest).mockResolvedValue(saved)
    await act(async () => void (await result.current.save(edited)))
    expect(result.current.manifest).toEqual(edited)
    expect(cachedSaves()).toContain(SECRET_URL)

    await act(() => lockVault())

    expect(result.current.manifest).toBeNull()
    expect(cachedSaves()).not.toContain(SECRET_URL)
  })

  it('forgets the manifest when only the key is removed', async () => {
    const { result } = await renderUnlocked()

    await act(async () => {
      await chrome.storage.session.remove(STORAGE_KEYS.KEYSTORE)
    })

    expect(result.current.manifest).toBeNull()
  })

  it('shows what another page saved', async () => {
    const { result, edited } = await renderUnlocked()

    await act(() =>
      saveManifestData({ manifest: edited, etag: 'etag-4', serverVersion: 4 })
    )

    await waitFor(() => expect(result.current.manifest).toEqual(edited))
  })

  it('forgets the save the hook itself still points to', async () => {
    seedUnlocked()
    vi.mocked(putVaultManifest).mockResolvedValue(saved)
    const queryClient = new QueryClient()
    const { result } = renderHook(() => useQueryVault(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      )
    })
    const { manifest, etag, serverVersion } = makeManifestData()
    await act(async () => {
      await result.current.saveManifest.mutateAsync({
        manifest,
        etag,
        serverVersion
      })
    })
    await waitFor(() =>
      expect(result.current.saveManifest.variables).toBeDefined()
    )

    act(() => result.current.forgetSavedManifests())

    await waitFor(() =>
      expect(result.current.saveManifest.variables).toBeUndefined()
    )
    expect(result.current.saveManifest.data).toBeUndefined()
  })

  it('forgets a save that completes after the lock', async () => {
    const { result, edited, cachedSaves } = await renderUnlocked()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let finishSave!: (value: typeof saved) => void
    vi.mocked(putVaultManifest).mockReturnValue(
      new Promise((resolve) => (finishSave = resolve))
    )
    let saving!: Promise<unknown>
    act(() => void (saving = result.current.save(edited)))
    await waitFor(() => expect(putVaultManifest).toHaveBeenCalled())

    await act(() => lockVault())
    await act(async () => {
      finishSave(saved)
      await saving
    })

    await waitFor(() => expect(result.current.manifest).toBeNull())
    expect(cachedSaves()).not.toContain(SECRET_URL)
    expect(JSON.stringify(getChromeStorageSnapshot())).not.toContain(SECRET_URL)
  })
})
