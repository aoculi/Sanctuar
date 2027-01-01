/**
 * Single place that decides what a locked or logged-out vault leaves on disk.
 */

import { STORAGE_KEYS } from '@/lib/constants'
import { clearStorageItems, setStorageItem } from '@/lib/storage'

/** Readable without any key: must never outlive an unlocked vault */
const UNLOCKED_ONLY_KEYS = [STORAGE_KEYS.KEYSTORE, STORAGE_KEYS.MANIFEST]

/**
 * Soft lock: drop the key and the decrypted manifest, keep the session and the
 * encrypted manifest so the vault can be reopened with the PIN, even offline.
 *
 * Secrets go first (in one change event), then the flag, so observers never see
 * keystore + is_locked at the same time (which would flash the PIN screen).
 */
export async function lockVault(): Promise<void> {
  await clearStorageItems(UNLOCKED_ONLY_KEYS)
  await setStorageItem(STORAGE_KEYS.IS_SOFT_LOCKED, true)
}

/**
 * Logout: drop everything tied to the session.
 * The PIN store and the PIN attempt counter persist, tied to the account.
 */
export async function clearVaultStorage(): Promise<void> {
  await clearStorageItems([
    STORAGE_KEYS.SESSION,
    ...UNLOCKED_ONLY_KEYS,
    STORAGE_KEYS.ENCRYPTED_MANIFEST,
    STORAGE_KEYS.IS_SOFT_LOCKED,
    STORAGE_KEYS.LAST_COLLECTION
  ])
}
