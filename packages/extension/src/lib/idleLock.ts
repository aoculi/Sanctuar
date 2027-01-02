/**
 * Locking the vault after a while without activity, with or without a PIN.
 *
 * The time of the last activity is in memory next to the vault key, and always
 * stored together with it. It comes from the clock of this device only.
 */

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import {
  getAutoLockTimeout,
  getStorageItem,
  setStorageItem
} from '@/lib/storage'
import { lockVault } from '@/lib/vaultLock'

/**
 * Lock the vault if nobody used it for too long
 * @returns Whether the vault is open
 */
export async function lockIfIdle(): Promise<boolean> {
  // The key first: an unlock between the two reads then cannot look idle
  if (!(await getStorageItem(STORAGE_KEYS.KEYSTORE))) return false
  const lastActivity = await getStorageItem<number>(STORAGE_KEYS.LAST_ACTIVITY)
  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  const timeout = await getAutoLockTimeout(session?.userId ?? null)

  const idleFor = Date.now() - (lastActivity ?? 0)
  if (idleFor <= timeout) {
    // The clock was set back: do not wait until it is past that time again
    if (idleFor < 0)
      await setStorageItem(STORAGE_KEYS.LAST_ACTIVITY, Date.now())
    return true
  }
  await lockVault()
  return false
}

/**
 * The user did something. Checks the time first: after the computer slept, the
 * first movement of the mouse must not keep a vault open that had to lock.
 */
export async function recordActivity(): Promise<void> {
  if (await lockIfIdle()) {
    await setStorageItem(STORAGE_KEYS.LAST_ACTIVITY, Date.now())
  }
}
