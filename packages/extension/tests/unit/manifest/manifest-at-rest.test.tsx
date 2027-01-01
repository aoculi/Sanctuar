import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/api/vault-api', () => ({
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

import { putVaultManifest } from '@/api/vault-api'
import {
  ManifestProvider,
  loadEncryptedManifestData,
  saveManifestData,
  useManifest
} from '@/components/hooks/providers/useManifestProvider'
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

  it('takes the decrypted manifest back when the vault locks during the write', async () => {
    seedUnlocked()
    const lockOnWrite = (changes: Record<string, unknown>) => {
      if (changes[STORAGE_KEYS.MANIFEST]) {
        chrome.storage.onChanged.removeListener(lockOnWrite)
        // The auto-lock removed the manifest just before this write landed
        chrome.storage.local.remove(STORAGE_KEYS.KEYSTORE)
      }
    }
    chrome.storage.onChanged.addListener(lockOnWrite)

    await saveManifestData(makeManifestData())

    expect(JSON.stringify(getChromeStorageSnapshot())).not.toContain(SECRET_URL)
  })

  it('still saves when there is no room for the encrypted copy', async () => {
    seedUnlocked()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const set = chrome.storage.local.set.bind(chrome.storage.local) as (
      items: Record<string, unknown>,
      callback: () => void
    ) => void
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(((
      items: Record<string, unknown>,
      callback: () => void
    ) => {
      if (!(STORAGE_KEYS.ENCRYPTED_MANIFEST in items)) return set(items, callback)
      const runtime = chrome.runtime as { lastError?: { message: string } }
      runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' }
      callback()
      runtime.lastError = undefined
    }) as never)

    await saveManifestData(makeManifestData())

    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.MANIFEST]).toBeDefined()
    expect(snapshot[STORAGE_KEYS.ENCRYPTED_MANIFEST]).toBeUndefined()
  })
})

describe('open page when the vault locks', () => {
  async function renderUnlocked() {
    seedUnlocked()
    const data = makeManifestData()
    seedChromeStorage({ [STORAGE_KEYS.MANIFEST]: data })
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
