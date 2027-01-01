import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'

import { useQueryVault } from '@/components/hooks/queries/useQueryVault'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { hashUrls, sendSavedUrls } from '@/lib/savedBadge'
import { STORAGE_KEYS } from '@/lib/constants'
import { encryptManifest, type EncryptedManifestPayload } from '@/lib/manifest'
import { clearStorageItem, getStorageItem, setStorageItem } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'

export type StoredManifestData = {
  manifest: ManifestV1
  etag: string | null
  serverVersion: number
}

export async function loadManifestData(): Promise<StoredManifestData | null> {
  const stored = await getStorageItem<StoredManifestData>(STORAGE_KEYS.MANIFEST)
  if (stored?.manifest) {
    return stored
  }

  const oldManifest = await getStorageItem<ManifestV1>(STORAGE_KEYS.MANIFEST)
  if (oldManifest && 'items' in oldManifest) {
    const oldMeta = await getStorageItem<{ etag: string; version: number }>(
      'manifest_meta'
    ).catch(() => null)
    return {
      manifest: oldManifest,
      etag: oldMeta?.etag ?? null,
      serverVersion: oldMeta?.version ?? oldManifest.version ?? 0
    }
  }

  return null
}

/** The manifest as it may stay on disk while the vault is locked */
export type StoredEncryptedManifest = EncryptedManifestPayload & {
  etag: string | null
}

export function loadEncryptedManifestData(): Promise<StoredEncryptedManifest | null> {
  return getStorageItem<StoredEncryptedManifest>(
    STORAGE_KEYS.ENCRYPTED_MANIFEST
  )
}

/**
 * Store the decrypted manifest for the unlocked vault, plus an encrypted copy
 * that survives a lock.
 * @throws KeysNotAvailableError if the vault is locked: nothing is written
 */
export async function saveManifestData(
  data: StoredManifestData
): Promise<void> {
  const encrypted: StoredEncryptedManifest = {
    ...(await encryptManifest(data.manifest, data.serverVersion)),
    etag: data.etag
  }
  await setStorageItem(STORAGE_KEYS.MANIFEST, data).catch(async () => {
    // Storage full: the previous encrypted copy is the part we can do without
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
    await setStorageItem(STORAGE_KEYS.MANIFEST, data)
  })

  // The vault may have been locked while we were encrypting or writing
  if (!(await getStorageItem(STORAGE_KEYS.KEYSTORE))) {
    await clearStorageItem(STORAGE_KEYS.MANIFEST)
    return
  }

  try {
    await setStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST, encrypted)
  } catch (error) {
    // Most likely the storage quota on a very large vault. Only offline PIN
    // unlock needs this copy, so drop the outdated one and carry on.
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
  setManifestFromLogin: (data: StoredManifestData) => void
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
  const [isLoading, setIsLoading] = useState(true)
  const isSavingRef = useRef(false)

  /** Drop every decrypted copy this page holds in memory */
  const forgetManifest = useCallback(() => {
    setManifest(null)
    setEtag(null)
    setServerVersion(0)
    forgetSavedManifests()
  }, [forgetSavedManifests])

  const loadManifest = useCallback(async () => {
    try {
      const data = await loadManifestData()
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
      console.error('Failed to load manifest from storage:', error)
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
      if (areaName !== 'local') return

      // Locked or logged out, here or in another page
      const keystoreChange = changes[STORAGE_KEYS.KEYSTORE]
      if (keystoreChange && !keystoreChange.newValue) {
        forgetManifest()
        return
      }

      if (!changes[STORAGE_KEYS.MANIFEST]) return

      // Skip if we're the ones who triggered the save
      if (isSavingRef.current) {
        return
      }

      const change = changes[STORAGE_KEYS.MANIFEST]
      const newData = change.newValue as StoredManifestData | undefined

      if (!newData || !newData.manifest) {
        forgetManifest()
        return
      }

      setManifest(newData.manifest)
      setEtag(newData.etag)
      setServerVersion(newData.serverVersion)
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
    }
  }, [forgetManifest])

  const clear = useCallback(() => {
    forgetManifest()
    clearStorageItem(STORAGE_KEYS.MANIFEST).catch(() => {})
  }, [forgetManifest])

  /**
   * Save an updated manifest to server and storage
   */
  const save = useCallback(
    async (updatedManifest: ManifestV1) => {
      if (!manifest) {
        throw new Error('Cannot save: manifest not loaded')
      }

      const result = await saveManifestMutation.mutateAsync({
        manifest: updatedManifest,
        etag,
        serverVersion,
        baseSnapshot: manifest
      })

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

      setManifest({ ...result.manifest })
      setEtag(result.etag)
      setServerVersion(result.version)

      return result
    },
    [manifest, etag, serverVersion, saveManifestMutation]
  )

  const reload = useCallback(async () => {
    await loadManifest()
  }, [loadManifest])

  const setManifestFromLogin = useCallback((data: StoredManifestData) => {
    setManifest(data.manifest)
    setEtag(data.etag)
    setServerVersion(data.serverVersion)
    setIsLoading(false)
  }, [])

  const contextValue: ManifestContextType = {
    manifest,
    isLoading,
    isSaving: saveManifestMutation.isPending,
    save,
    reload,
    clear,
    setManifestFromLogin
  }

  return (
    <ManifestContext.Provider value={contextValue}>
      {children}
    </ManifestContext.Provider>
  )
}
