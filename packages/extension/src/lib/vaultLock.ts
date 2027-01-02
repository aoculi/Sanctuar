/**
 * Single place that decides what a locked or logged-out vault leaves on disk.
 */

import {
  getLockStateKey,
  getPinStoreKey,
  getSettingsKey,
  STORAGE_KEYS
} from '@/lib/constants'
import {
  clearStorageItem,
  clearStorageItems,
  getStorageItem,
  getUserLockState,
  type PinStoreData
} from '@/lib/storage'
import type { HeldShare } from '@/lib/pin'

/**
 * Lock: drop the vault key. The session and the encrypted manifest stay, so the
 * vault can be reopened with the PIN. Closing the browser has the same effect.
 */
export function lockVault(): Promise<void> {
  return clearStorageItem(STORAGE_KEYS.KEYSTORE)
}

/** Is there anything of a vault left on this device, open or not? */
export async function hasVaultCopy(): Promise<boolean> {
  return (
    !!(await getStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)) ||
    !!(await getStorageItem(STORAGE_KEYS.KEYSTORE))
  )
}

/**
 * Can this PIN open the vault if the server does not help? Here and not in
 * lib/pin, to keep the cryptography out of the background script.
 */
export async function pinWorksWithoutServer(
  pinStore: PinStoreData
): Promise<boolean> {
  if ((await getUserLockState(pinStore.userId)).isHardLocked) return false
  if (pinStore.version !== 2) return true
  const held = await getStorageItem<HeldShare>(STORAGE_KEYS.PIN_SHARE)
  return held?.pinId === pinStore.pinId
}

const SESSION_KEYS = [
  STORAGE_KEYS.SESSION,
  STORAGE_KEYS.KEYSTORE,
  STORAGE_KEYS.PIN_SHARE,
  STORAGE_KEYS.ENCRYPTED_MANIFEST,
  STORAGE_KEYS.PENDING_SAVE,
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
 * @param pinOf - Drop the PIN of this account too, in the same call: a page that
 *   closes half-way must not leave it behind
 */
export async function clearVaultStorage({
  pinOf
}: { pinOf?: string } = {}): Promise<void> {
  await clearStorageItems([...SESSION_KEYS, ...(pinOf ? pinKeys(pinOf) : [])])
}

/**
 * The account was deleted: drop everything about it, in one call. A new key that
 * holds something about an account must be added here.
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
    ...(keepVault ? [] : SESSION_KEYS),
    ...pinKeys(userId),
    getSettingsKey(userId)
  ])
}
