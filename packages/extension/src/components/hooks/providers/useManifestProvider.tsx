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
import { useLatest } from '@/components/hooks/useLatest'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { hashUrls, sendSavedUrls } from '@/lib/savedBadge'
import { STORAGE_KEYS } from '@/lib/constants'
import { EarlierSaveError, UnconfirmedSaveError } from '@/lib/errors'
import { openVaultData, type OpenedVault } from '@/lib/localCopy'
import {
  decryptManifest,
  encryptManifest,
  isUnreadable,
  hasStatus,
  KeysNotAvailableError,
  UnreadableVaultError,
  type EncryptedManifest,
  type EncryptedManifestPayload,
  type SaveManifestResult
} from '@/lib/manifest'
import {
  canNoLongerArrive,
  forgetSave,
  getPendingSave,
  type PendingSave
} from '@/lib/pendingSave'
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

  // A save that wanted to make this version, or an earlier one, is in it or can
  // no longer arrive
  await forgetSave(({ version }) => version <= data.serverVersion)
}

/** How long a page waits for the server before it shows the copy it has */
const MAX_LOAD_WAIT_MS = 5_000

/**
 * A page was closed before its last save was confirmed: look at what the server
 * has, as the copy here may be older.
 * @param onLate - Gets the answer that is still to come, if that takes too long
 * @returns null if there is no such save, or no answer yet
 */
async function loadAfterPendingSave(
  onLate: (answer: Promise<EncryptedManifest | null>) => void
): Promise<OpenedVault | null> {
  if (!(await getPendingSave())) return null
  if (!(await getStorageItem(STORAGE_KEYS.KEYSTORE))) return null
  const answer = fetchVaultManifest().catch(() => null)
  const server = await Promise.race([
    answer,
    new Promise<'late'>((resolve) =>
      setTimeout(() => resolve('late'), MAX_LOAD_WAIT_MS)
    )
  ])
  if (server === 'late') {
    onLate(answer)
    return null
  }
  if (!server) return null
  // The copy is up to date, or newer: another page can be saving right now
  if (server.etag === (await loadEncryptedManifestData())?.etag) {
    await forgetSave(canNoLongerArrive)
    return null
  }
  return openAndStore(server).catch((error) => {
    console.warn('Failed to open the manifest of the server:', error)
    return null
  })
}

async function openAndStore(server: EncryptedManifest): Promise<OpenedVault> {
  const opened = await openVaultData(server)
  if (opened.data && !opened.isStored) await saveManifestData(opened.data)
  return opened
}

type ManifestContextType = {
  manifest: ManifestV1 | null
  isLoading: boolean
  isSaving: boolean
  /**
   * @throws UnconfirmedSaveError if the server did not answer
   * @throws EarlierSaveError, without saving, if it turns out that the last save
   *   which was not confirmed did arrive, or that another device saved since
   */
  save: (updatedManifest: ManifestV1) => Promise<{
    manifest: ManifestV1
    etag: string
    version: number
  }>
  reload: () => Promise<void>
  /**
   * Find out how the last save ended, if the server did not answer then, and show
   * what it has. Never saves anything.
   * @returns null if there was no such save, or if that is still not known
   */
  checkLastSave: () => Promise<'saved' | 'changed' | 'notSaved' | null>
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
  /** How many saves are on their way */
  const [savesInFlight, setSavesInFlight] = useState(0)
  /** The last save, if the server did not answer. See checkLastSave */
  const pendingSaveRef = useRef<
    (Pick<PendingSave, 'version' | 'nonce'> & { isOwn: boolean }) | null
  >(null)
  /** What the first load asked the server for, and did not wait for */
  const lateAnswerRef = useRef<Promise<EncryptedManifest | null> | null>(null)
  /** Goes up with every change, so that a slower, older load is ignored */
  const revisionRef = useRef(0)

  /** After loading a version: one that was sent, here or in another page */
  const notePendingSave = useCallback(async (serverVersion: number) => {
    const revision = revisionRef.current
    const stored = await getPendingSave().catch(() => null)
    // Something newer was saved or loaded meanwhile
    if (revision !== revisionRef.current) return
    const own = pendingSaveRef.current?.isOwn ? pendingSaveRef.current : null
    pendingSaveRef.current =
      [own, stored && { ...stored, isOwn: false }].find(
        (save) => save && save.version > serverVersion
      ) ?? null
  }, [])

  const noteUnconfirmed = (error: unknown) => {
    if (error instanceof UnconfirmedSaveError && error.sent) {
      pendingSaveRef.current = { ...error.sent, isOwn: true }
    }
  }

  /** Drop every decrypted copy this page holds in memory */
  const forgetManifest = useCallback(() => {
    revisionRef.current++
    setManifest(null)
    setEtag(null)
    setServerVersion(0)
    setIsServerUnreadable(false)
    pendingSaveRef.current = null
    forgetSavedManifests()
  }, [forgetSavedManifests])

  const loadManifest = useCallback(
    async ({ isFirstLoad = false } = {}) => {
      const revision = ++revisionRef.current
      try {
        const checked = isFirstLoad
          ? await loadAfterPendingSave(
              (answer) => (lateAnswerRef.current = answer)
            )
          : null
        const data = checked?.data ?? (await loadManifestData())
        if (data) await notePendingSave(data.serverVersion)
        if (revision !== revisionRef.current) return
        setIsServerUnreadable(checked?.isServerUnreadable ?? false)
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
    },
    [notePendingSave]
  )

  useEffect(() => {
    loadManifest({ isFirstLoad: true })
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

    pendingSaveRef.current = null
    revisionRef.current++
    setManifest({ ...result.manifest })
    setEtag(result.etag)
    setServerVersion(result.version)
    setIsServerUnreadable(false)
  }, [])

  const findOutLastSave = async (
    pending: NonNullable<typeof pendingSaveRef.current>
  ) => {
    const late = await lateAnswerRef.current
    lateAnswerRef.current = null
    const server =
      late ??
      (await fetchVaultManifest().catch((error: unknown) => {
        // There is no vault: the next save must not wait for one
        if (hasStatus(error, 404) && pendingSaveRef.current === pending) {
          pendingSaveRef.current = null
        }
        return null
      }))
    // Locked, or loaded again, meanwhile
    if (!server || pendingSaveRef.current !== pending) return null
    if (server.etag === etag) {
      pendingSaveRef.current = null
      await forgetSave(canNoLongerArrive)
      // Otherwise, another page can be sending it right now
      return pending.isOwn ? ('notSaved' as const) : null
    }

    const revision = ++revisionRef.current
    isSavingRef.current = true
    const { data, isServerUnreadable } = await openAndStore(server).finally(
      () => (isSavingRef.current = false)
    )
    if (pendingSaveRef.current === pending) pendingSaveRef.current = null
    if (data && revision === revisionRef.current) {
      setManifest(data.manifest)
      setEtag(data.etag)
      setServerVersion(data.serverVersion)
      setIsServerUnreadable(isServerUnreadable)
    }
    return server.nonce === pending.nonce
      ? ('saved' as const)
      : ('changed' as const)
  }

  const latestFindOut = useLatest(findOutLastSave)
  const checkRef = useRef<ReturnType<typeof findOutLastSave> | null>(null)
  const checkLastSave = useCallback(async () => {
    const pending = pendingSaveRef.current
    if (!pending) return null
    // The notice and the next save can both ask: only one of them may think
    // that there is nothing to find out
    checkRef.current ??= latestFindOut.current(pending).finally(() => {
      checkRef.current = null
    })
    return checkRef.current
  }, [latestFindOut])

  // The page shows the copy it has if the server is slow: go on finding out
  useEffect(() => {
    if (isLoading) return
    checkLastSave().catch((error) =>
      console.warn('Could not check the last save:', error)
    )
  }, [isLoading, checkLastSave])

  /**
   * Save an updated manifest to server and storage
   */
  const save = useCallback(
    async (updatedManifest: ManifestV1) => {
      if (!manifest) {
        throw new Error('Cannot save: manifest not loaded')
      }

      setSavesInFlight((count) => count + 1)
      try {
        // What is saved now may be the same change, made again
        const pending = pendingSaveRef.current
        if (pending) {
          const outcome = await checkLastSave()
          if (outcome === 'saved' || outcome === 'changed') {
            throw new EarlierSaveError(
              outcome === 'saved' ? pending.nonce : null
            )
          }
          if (pendingSaveRef.current) throw new UnconfirmedSaveError()
        }

        const result = await saveManifestMutation
          .mutateAsync({
            manifest: updatedManifest,
            etag,
            serverVersion,
            baseSnapshot: manifest
          })
          .catch((error: unknown) => {
            if (error instanceof UnreadableVaultError)
              setIsServerUnreadable(true)
            throw error
          })
        await keep(result)
        return result
      } catch (error) {
        noteUnconfirmed(error)
        throw error
      } finally {
        setSavesInFlight((count) => count - 1)
      }
    },
    [manifest, etag, serverVersion, saveManifestMutation, keep, checkLastSave]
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
        noteUnconfirmed(error)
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
      if (data) void notePendingSave(data.serverVersion)
    },
    [notePendingSave]
  )

  const contextValue: ManifestContextType = {
    manifest,
    isLoading,
    isSaving: savesInFlight > 0,
    save,
    reload,
    checkLastSave,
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
