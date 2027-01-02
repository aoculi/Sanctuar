import {
  DEFAULT_AUTO_LOCK_TIMEOUT,
  DEFAULT_AUTO_LOCK_TIMEOUT_MS,
  LEGACY_LOCAL_KEYS,
  SESSION_AREA_KEYS,
  STORAGE_KEYS
} from '@/lib/constants'
import {
  getLockStateKey,
  getPinStoreKey,
  getSettingsKey
} from '@/lib/constants'

/**
 * Settings interface
 * Note: apiUrl is stored separately in STORAGE_KEYS.API_URL (global, not per-user)
 */
export interface Settings {
  showHiddenBookmarks: boolean
  autoLockTimeout: string
  useCodePin: boolean
  theme: 'dark' | 'light'
  /** Show a ✓ badge on the toolbar icon when the current page is saved */
  showSavedBadge: boolean
  /** Popup opened on a page that isn't saved yet: show the form or save at once */
  popupOpenAction: 'form' | 'save'
  /** After saving from the popup: show the confirmation or close automatically */
  afterSave: 'confirm' | 'close'
}

/**
 * AAD context for authenticated encryption (used in PIN store)
 */
export type AadContext = {
  userId: string
  vaultId: string
  wmkLabel: string
  manifestLabel: string
}

/**
 * PIN set up by an earlier version. Everything needed to try PINs is on disk,
 * so it is replaced at the first unlock (see lib/pin).
 */
export interface PinStoreV1 {
  pinHash: string // Argon2id hash for verification
  pinHashSalt: string // Salt for PIN hash (base64)
  pinKeySalt: string // Salt for PIN encryption key (base64)
  encryptedMak: string // MAK encrypted with PIN (base64: nonce || ciphertext)
  aadContext: AadContext // For manifest decryption
  userId: string
  vaultId: string
  version: 1
}

/** Needs the server's half to open the MAK: see lib/pin */
export interface PinStoreV2 {
  pinId: string // Id of the server's half
  salt: string // For the key derived from the PIN. Never leaves this device
  encryptedMak: string // With the PIN and the server's half (nonce || ciphertext)
  sealedPinKey: string // Key derived from the PIN, encrypted with the MAK
  aadContext: AadContext
  userId: string
  vaultId: string
  version: 2
}

export type PinStoreData = PinStoreV1 | PinStoreV2

/**
 * Lock state tracking for PIN attempts
 */
export interface LockState {
  failedPinAttempts: number
  lastFailedAttempt: number | null
  isHardLocked: boolean // Requires password
  hardLockedAt: number | null
}

/**
 * Storage error class for handling storage operation failures
 */
export class StorageError extends Error {
  constructor(
    message: string,
    public readonly operation: 'get' | 'set' | 'remove',
    public readonly key: string,
    public readonly cause?: chrome.runtime.LastError
  ) {
    super(message)
    this.name = 'StorageError'
  }
}

type Area = 'local' | 'session'

const areaOf = (key: string): Area =>
  SESSION_AREA_KEYS.includes(key) ? 'session' : 'local'

/** Run one storage call, turning its callback and lastError into a promise */
function callStorage<T>(
  operation: StorageError['operation'],
  area: Area,
  key: string,
  call: (
    storage: chrome.storage.StorageArea,
    done: (result?: unknown) => void
  ) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const storage = chrome?.storage?.[area]
    if (!storage) {
      reject(
        new StorageError(
          `chrome.storage.${area} is not available`,
          operation,
          key
        )
      )
      return
    }
    call(storage, (result) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(
          new StorageError(
            `Failed to ${operation} storage item: ${error.message}`,
            operation,
            key,
            error
          )
        )
        return
      }
      resolve(result as T)
    })
  })
}

/**
 * Get a stored value
 * @returns Promise resolving to the value or null if not found
 * @throws StorageError if storage operation fails
 */
export async function getStorageItem<T>(key: string): Promise<T | null> {
  const result = await callStorage<Record<string, T>>(
    'get',
    areaOf(key),
    key,
    (storage, done) => storage.get(key, done)
  )
  return result[key] ?? null
}

/**
 * Store a value
 * @throws StorageError if storage operation fails
 */
export function setStorageItem(key: string, value: unknown): Promise<void> {
  return callStorage('set', areaOf(key), key, (storage, done) =>
    storage.set({ [key]: value }, done)
  )
}

/**
 * Store several values of the same area at once: all of them or none
 * @throws StorageError if storage operation fails
 */
export function setStorageItems(items: Record<string, unknown>): Promise<void> {
  const [key] = Object.keys(items)
  return callStorage('set', areaOf(key), key, (storage, done) =>
    storage.set(items, done)
  )
}

/**
 * Remove a stored value
 * @throws StorageError if storage operation fails
 */
export function clearStorageItem(key: string): Promise<void> {
  return clearStorageItems([key])
}

/**
 * Remove several values. Those in memory go first, as they are the secret ones,
 * and a failure there does not keep the others.
 * @throws StorageError if storage operation fails
 */
export async function clearStorageItems(keys: string[]): Promise<void> {
  const results = []
  for (const area of ['session', 'local'] as const) {
    const ofArea = keys.filter((key) => areaOf(key) === area)
    if (ofArea.length === 0) continue
    results.push(
      await callStorage('remove', area, ofArea.join(','), (storage, done) =>
        storage.remove(ofArea, done)
      ).then(
        () => null,
        (error: unknown) => ({ error })
      )
    )
  }
  const failed = results.find((result) => result !== null)
  if (failed) throw failed.error
}

/** Delete what earlier versions wrote to disk in the clear */
export function clearLegacyItems(): Promise<void> {
  return callStorage(
    'remove',
    'local',
    LEGACY_LOCAL_KEYS.join(','),
    (storage, done) => storage.remove(LEGACY_LOCAL_KEYS, done)
  )
}

type StorageChanges = { [key: string]: chrome.storage.StorageChange }

/**
 * Keep the changes of a storage event that were made where the key belongs.
 * For use in every chrome.storage.onChanged listener: removing the key that an
 * earlier version left on disk must not look like a lock.
 */
export function ownChanges(
  changes: StorageChanges,
  areaName: string
): StorageChanges {
  return Object.fromEntries(
    Object.entries(changes).filter(([key]) => areaOf(key) === areaName)
  )
}

/**
 * Get settings key for a specific user
 */
function getSettingsKeyOrGlobal(userId: string | null): string {
  return userId ? getSettingsKey(userId) : STORAGE_KEYS.SETTINGS
}

/**
 * Get settings from chrome.storage.local for a specific user
 */
export function getSettings(
  userId: string | null = null
): Promise<Settings | null> {
  const key = getSettingsKeyOrGlobal(userId)
  return getStorageItem<Settings>(key)
}

/**
 * Set settings in chrome.storage.local for a specific user
 * @throws StorageError if storage operation fails
 */
export function setSettings(
  settings: Settings,
  userId: string | null = null
): Promise<void> {
  const key = getSettingsKeyOrGlobal(userId)
  return setStorageItem(key, settings)
}

/**
 * Get default settings object
 */
export function getDefaultSettings(): Settings {
  return {
    showHiddenBookmarks: false,
    autoLockTimeout: DEFAULT_AUTO_LOCK_TIMEOUT,
    useCodePin: false,
    theme: 'dark',
    showSavedBadge: true,
    popupOpenAction: 'form',
    afterSave: 'confirm'
  }
}

/**
 * Default API URL
 */
export const DEFAULT_API_URL = 'http://127.0.0.1:3500'

/**
 * Get API URL from storage (global setting, not user-specific)
 * @returns API URL string, defaults to DEFAULT_API_URL if not set
 */
export async function getApiUrl(): Promise<string> {
  const storedUrl = await getStorageItem<string>(STORAGE_KEYS.API_URL)
  if (storedUrl && storedUrl.trim() !== '') {
    return storedUrl.trim()
  }
  // Return default if not set
  return DEFAULT_API_URL
}

/**
 * Set API URL in storage (global setting, not user-specific)
 * @param url - API URL to store
 */
export async function setApiUrl(url: string): Promise<void> {
  await setStorageItem(STORAGE_KEYS.API_URL, url.trim())
}

/**
 * Parse auto-lock timeout string to milliseconds. Earlier versions stored 'never'
 * by themselves for users without a PIN: it was never a choice, so it means the
 * default.
 */
export function parseAutoLockTimeout(timeout: string): number {
  const match = timeout.match(/^(\d+)(min|h)$/)
  if (!match) {
    return DEFAULT_AUTO_LOCK_TIMEOUT_MS
  }

  const value = parseInt(match[1], 10)
  const unit = match[2]

  if (unit === 'h') {
    return value * 60 * 60 * 1000
  } else {
    return value * 60 * 1000
  }
}

/**
 * Get auto-lock timeout from settings
 */
export async function getAutoLockTimeout(
  userId: string | null = null
): Promise<number> {
  const settings = (await getSettings(userId)) || getDefaultSettings()
  const timeout = parseAutoLockTimeout(
    settings.autoLockTimeout || DEFAULT_AUTO_LOCK_TIMEOUT
  )
  return timeout
}

/**
 * Get PIN store for a specific user
 */
export async function getPinStore(
  userId: string
): Promise<PinStoreData | null> {
  const key = getPinStoreKey(userId)
  return getStorageItem<PinStoreData>(key)
}

/**
 * Set PIN store for a specific user
 */
export async function setPinStore(
  data: PinStoreData,
  userId: string
): Promise<void> {
  const key = getPinStoreKey(userId)
  return setStorageItem(key, data)
}

/**
 * Clear PIN store for a specific user
 */
export async function clearPinStore(userId: string): Promise<void> {
  const key = getPinStoreKey(userId)
  return clearStorageItem(key)
}

/**
 * Get lock state for a specific user
 */
export async function getUserLockState(userId: string): Promise<LockState> {
  const key = getLockStateKey(userId)
  const state = await getStorageItem<LockState>(key)
  return (
    state || {
      failedPinAttempts: 0,
      lastFailedAttempt: null,
      isHardLocked: false,
      hardLockedAt: null
    }
  )
}

/**
 * Set lock state for a specific user
 */
export async function setUserLockState(
  state: LockState,
  userId: string
): Promise<void> {
  const key = getLockStateKey(userId)
  return setStorageItem(key, state)
}

/**
 * Clear lock state for a specific user
 */
export async function clearUserLockState(userId: string): Promise<void> {
  const key = getLockStateKey(userId)
  return clearStorageItem(key)
}
