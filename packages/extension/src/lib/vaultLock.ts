/**
 * Single place that decides what a locked or logged-out vault leaves on disk.
 */

import {
  getLockStateKey,
  getPinStoreKey,
  getSettingsKey,
  STORAGE_KEYS
} from '@/lib/constants'
import { clearStorageItems, setStorageItem } from '@/lib/storage'

/** Readable without any key: must never outlive an unlocked vault */
const UNLOCKED_ONLY_KEYS = [STORAGE_KEYS.KEYSTORE, STORAGE_KEYS.MANIFEST]

/** Written by older versions, see loadManifestData() */
const LEGACY_MANIFEST_META = 'manifest_meta'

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

const SESSION_KEYS = [
  STORAGE_KEYS.SESSION,
  ...UNLOCKED_ONLY_KEYS,
  STORAGE_KEYS.ENCRYPTED_MANIFEST,
  STORAGE_KEYS.IS_SOFT_LOCKED,
  STORAGE_KEYS.LAST_COLLECTION,
  STORAGE_KEYS.LAST_SESSION_CHECK
]

const pinKeys = (userId: string) => [
  getPinStoreKey(userId),
  getLockStateKey(userId)
]

/**
 * Logout: drop everything tied to the session.
 * The PIN store and the PIN attempt counter persist, tied to the account.
 * @param pinOf - Drop the PIN of this account too, in the same change: a page
 *   that closes half-way must not leave it behind
 */
export async function clearVaultStorage({
  pinOf
}: { pinOf?: string } = {}): Promise<void> {
  await clearStorageItems([...SESSION_KEYS, ...(pinOf ? pinKeys(pinOf) : [])])
}

/** Drop the PIN of an account, which would still open its vault key */
export async function clearPinStorage(userId: string): Promise<void> {
  await clearStorageItems(pinKeys(userId))
}

/**
 * The account was deleted: drop everything about it, in one change event. A new
 * key that holds something about an account must be added here.
 *
 * The `login_key_account` marks stay (see lib/loginKeyAccounts). They contain no
 * login, and only if they outlive a deletion can a server not use a false one to
 * be sent the password at the next sign-in.
 * @param keepVault - The session and vault stored now belong to another account
 */
export async function clearAccountStorage(
  userId: string,
  { keepVault = false } = {}
): Promise<void> {
  await clearStorageItems([
    ...(keepVault ? [] : [...SESSION_KEYS, LEGACY_MANIFEST_META]),
    ...pinKeys(userId),
    getSettingsKey(userId)
  ])
}
