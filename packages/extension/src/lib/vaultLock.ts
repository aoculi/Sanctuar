/**
 * Single place that decides what a locked or logged-out vault leaves on disk.
 */

import { STORAGE_KEYS } from '@/lib/constants'
import { clearStorageItem, clearStorageItems } from '@/lib/storage'

/**
 * Lock: drop the vault key. The session and the encrypted manifest stay, so the
 * vault can be reopened with the PIN. Closing the browser has the same effect.
 */
export function lockVault(): Promise<void> {
  return clearStorageItem(STORAGE_KEYS.KEYSTORE)
}

/**
 * Logout: drop everything tied to the session.
 * The PIN store and the PIN attempt counter persist, tied to the account.
 */
export async function clearVaultStorage(): Promise<void> {
  await clearStorageItems([
    STORAGE_KEYS.KEYSTORE,
    STORAGE_KEYS.PIN_SHARE,
    STORAGE_KEYS.SESSION,
    STORAGE_KEYS.ENCRYPTED_MANIFEST,
    STORAGE_KEYS.LAST_COLLECTION
  ])
}
