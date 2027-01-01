import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'

import { fetchVaultManifest } from '@/api/vault-api'
import {
  manifestApi,
  useQueryVault
} from '@/components/hooks/queries/useQueryVault'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { hashUrls, sendSavedUrls } from '@/lib/savedBadge'
import { STORAGE_KEYS } from '@/lib/constants'
import {
  decryptManifest,
  encryptManifest,
  isUnreadable,
  KeysNotAvailableError,
  UnreadableVaultError,
  type EncryptedManifestPayload,
  type SaveManifestResult
} from '@/lib/manifest'
import {
  clearStorageItem,
  getStorageItem,
  ownChanges,
  setStorageItem
} from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'
import { restoreVersion, VaultChangedError } from '@/lib/vaultHistory'

export type StoredManifestData = {
  manifest: ManifestV1
  etag: string | null
  serverVersion: number
}

/** The manifest as it is stored on this device */
export type StoredEncryptedManifest = EncryptedManifestPayload & {
  etag: string | null
}

export function loadEncryptedManifestData(): Promise<StoredEncryptedManifest | null> {
  return getStorageItem<StoredEncryptedManifest>(
    STORAGE_KEYS.ENCRYPTED_MANIFEST
  )
}

async function openManifestData(
  encrypted: StoredEncryptedManifest
): Promise<StoredManifestData> {
  return {
    manifest: await decryptManifest(encrypted),
    etag: encrypted.etag,
    serverVersion: encrypted.version
  }
}

/**
 * Open the local copy of the manifest, or the server's if there is none: an
 * unlocked vault must never look empty because a copy is missing.
 * @returns null if the vault is locked
 */
export async function loadManifestData(): Promise<StoredManifestData | null> {
  if (!(await getStorageItem(STORAGE_KEYS.KEYSTORE))) return null

  const local = await loadEncryptedManifestData()
  if (local) {
    try {
      return await openManifestData(local)
    } catch (error) {
      if (error instanceof KeysNotAvailableError) return null
      console.warn('Failed to open the local manifest:', error)
    }
  }

  const data = await openManifestData(await fetchVaultManifest())
  await saveManifestData(data)
  return data
}

/**
 * Store the manifest, encrypted
 * @throws KeysNotAvailableError if the vault is locked: nothing is written
 */
export async function saveManifestData(
  data: StoredManifestData
): Promise<void> {
  const encrypted: StoredEncryptedManifest = {
    ...(await encryptManifest(data.manifest, data.serverVersion)),
    etag: data.etag
  }

  try {
    await setStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST, encrypted)
  } catch (error) {
    // Most likely the storage quota on a very large vault. Drop the outdated
    // copy: the next page then loads the manifest from the server.
    console.warn('Failed to store the encrypted manifest:', error)
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST).catch(() => {})
  }

  // Logged out meanwhile: unlike a lock, a logout keeps no copy at all
  if (!(await getStorageItem(STORAGE_KEYS.SESSION))) {
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
  }
}

type ManifestContextType = {
  manifest: ManifestV1 | null
  isLoading: boolean
  isSaving: boolean
  save: (updatedManifest: ManifestV1) => Promise<{
    manifest: ManifestV1
    etag: string
    version: number
  }>
  reload: () => Promise<void>
  clear: () => void
  /**
   * The vault on the server does not open (see lib/vaultHistory). `manifest` is then
   * the copy on this device, or null if there is none. Found out when unlocking,
   * loading or saving.
   */
  isServerUnreadable: boolean
  /**
   * Restore an earlier version of the vault
   * @param version - 'latest' to repair a vault that does not open on the server
   * @returns What was restored
   */
  restore: (version: number | 'latest') => Promise<ManifestV1>
  setManifestFromLogin: (
    data: StoredManifestData | null,
    state?: { isServerUnreadable: boolean }
  ) => void
}

const ManifestContext = createContext<ManifestContextType | null>(null)

export function useManifest() {
  const context = useContext(ManifestContext)
  if (!context) {
    throw new Error('useManifest must be used within a ManifestProvider')
  }
  return context
}

type ManifestProviderProps = {
  children: ReactNode
}

export function ManifestProvider({ children }: ManifestProviderProps) {
  const { saveManifest: saveManifestMutation, forgetSavedManifests } =
    useQueryVault()

  const [manifest, setManifest] = useState<ManifestV1 | null>(null)
  const [etag, setEtag] = useState<string | null>(null)
  const [serverVersion, setServerVersion] = useState(0)
  const [isServerUnreadable, setIsServerUnreadable] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const isSavingRef = useRef(false)
  /** Goes up with every change, so that a slower, older load is ignored */
  const revisionRef = useRef(0)

  /** Drop every decrypted copy this page holds in memory */
  const forgetManifest = useCallback(() => {
    revisionRef.current++
    setManifest(null)
    setEtag(null)
    setServerVersion(0)
    setIsServerUnreadable(false)
    forgetSavedManifests()
  }, [forgetSavedManifests])

  const loadManifest = useCallback(async () => {
    const revision = ++revisionRef.current
    try {
      const data = await loadManifestData()
      if (revision !== revisionRef.current) return
      setIsServerUnreadable(false)
      if (data) {
        setManifest(data.manifest)
        setEtag(data.etag)
        setServerVersion(data.serverVersion)
      } else {
        setManifest(null)
        setEtag(null)
        setServerVersion(0)
      }
    } catch (error) {
      console.error('Failed to load the manifest:', error)
      if (revision === revisionRef.current && isUnreadable(error)) {
        setIsServerUnreadable(true)
      }
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    loadManifest()
  }, [loadManifest])

  // A save or a load that was in flight when the vault locked ends up here with
  // a decrypted manifest: the keystore tells whether we may keep it.
  useEffect(() => {
    if (!manifest) return
    let cancelled = false
    getStorageItem(STORAGE_KEYS.KEYSTORE)
      .then((keystore) => {
        if (!cancelled && !keystore) forgetManifest()
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [manifest, forgetManifest])

  // Keep the background's "already saved" badge set current. Only hashes of
  // normalized URLs leave this page, and the background keeps them in memory.
  const { settings, isLoading: settingsLoading } = useSettings()
  const showSavedBadge = settings.showSavedBadge !== false
  useEffect(() => {
    if (isLoading || settingsLoading) return
    if (!manifest || !showSavedBadge) {
      sendSavedUrls(null)
      return
    }
    let cancelled = false
    hashUrls((manifest.items || []).map((item) => item.url))
      .then((hashes) => {
        if (!cancelled) sendSavedUrls(hashes)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [manifest, isLoading, settingsLoading, showSavedBadge])

  // Listen for storage changes to sync manifest across windows/tabs
  useEffect(() => {
    const handleStorageChange = async (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      const changed = ownChanges(changes, areaName)

      // Locked or logged out, here or in another page
      const keystoreChange = changed[STORAGE_KEYS.KEYSTORE]
      if (keystoreChange && !keystoreChange.newValue) {
        forgetManifest()
        return
      }

      // Removed: no room for it, or a logout, which removes the keystore too
      if (!changed[STORAGE_KEYS.ENCRYPTED_MANIFEST]?.newValue) return

      // Skip if we're the ones who triggered the save
      if (isSavingRef.current) {
        return
      }

      await loadManifest()
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
    }
  }, [forgetManifest, loadManifest])

  /** Store and show what was just saved on the server */
  const keep = useCallback(async (result: SaveManifestResult) => {
    try {
      isSavingRef.current = true
      await saveManifestData({
        manifest: result.manifest,
        etag: result.etag,
        serverVersion: result.version
      })
    } catch (error) {
      console.error('Failed to save manifest to local storage:', error)
    } finally {
      isSavingRef.current = false
    }

    revisionRef.current++
    setManifest({ ...result.manifest })
    setEtag(result.etag)
    setServerVersion(result.version)
    setIsServerUnreadable(false)
  }, [])

  /**
   * Save an updated manifest to server and storage
   */
  const save = useCallback(
    async (updatedManifest: ManifestV1) => {
      if (!manifest) {
        throw new Error('Cannot save: manifest not loaded')
      }

      const result = await saveManifestMutation
        .mutateAsync({
          manifest: updatedManifest,
          etag,
          serverVersion,
          baseSnapshot: manifest
        })
        .catch((error: unknown) => {
          if (error instanceof UnreadableVaultError) setIsServerUnreadable(true)
          throw error
        })
      await keep(result)
      return result
    },
    [manifest, etag, serverVersion, saveManifestMutation, keep]
  )

  // Not a mutation of React Query, which would hold on to the decrypted vault
  const restore = useCallback(
    async (version: number | 'latest') => {
      const local = manifest && { manifest, etag, serverVersion }
      try {
        const result = await restoreVersion(version, local, manifestApi)
        await keep(result)
        return result.manifest
      } catch (error) {
        if (error instanceof VaultChangedError) await loadManifest()
        throw error
      }
    },
    [manifest, etag, serverVersion, keep, loadManifest]
  )

  const reload = useCallback(async () => {
    await loadManifest()
  }, [loadManifest])

  const setManifestFromLogin = useCallback(
    (
      data: StoredManifestData | null,
      { isServerUnreadable } = { isServerUnreadable: false }
    ) => {
      revisionRef.current++
      setManifest(data?.manifest ?? null)
      setEtag(data?.etag ?? null)
      setServerVersion(data?.serverVersion ?? 0)
      setIsServerUnreadable(isServerUnreadable)
      setIsLoading(false)
    },
    []
  )

  const contextValue: ManifestContextType = {
    manifest,
    isLoading,
    isSaving: saveManifestMutation.isPending,
    save,
    reload,
    clear: forgetManifest,
    isServerUnreadable,
    restore,
    setManifestFromLogin
  }

  return (
    <ManifestContext.Provider value={contextValue}>
      {children}
    </ManifestContext.Provider>
  )
}
