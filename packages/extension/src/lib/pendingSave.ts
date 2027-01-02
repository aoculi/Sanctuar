/**
 * The last save that was sent, until it is known how it ended. The server can
 * have it although no answer came, or the popup closed before one could. Saving
 * the same thing again could then make it twice.
 */

import { STORAGE_KEYS } from '@/lib/constants'
import { clearStorageItem, getStorageItem, setStorageItem } from '@/lib/storage'

export type PendingSave = {
  /** The version it makes, if it arrives first */
  version: number
  /** Unique to this save: tells whether the server has it */
  nonce: string
  sentAt: number
}

/** Longer than any request lasts: what has not arrived by then never will */
const MAX_AGE_MS = 20 * 60 * 1000

export async function rememberSave(
  save: Pick<PendingSave, 'version' | 'nonce'>
): Promise<void> {
  try {
    const { version, nonce } = save
    const pending: PendingSave = { version, nonce, sentAt: Date.now() }
    await setStorageItem(STORAGE_KEYS.PENDING_SAVE, pending)
  } catch (error) {
    console.warn('Could not remember this save:', error)
  }
}

export const getPendingSave = () =>
  getStorageItem<PendingSave>(STORAGE_KEYS.PENDING_SAVE)

/** For `forgetSave`, once the server turned out not to have it */
export const canNoLongerArrive = ({ sentAt }: PendingSave) =>
  // abs: the clock may have been set back
  Math.abs(Date.now() - sentAt) > MAX_AGE_MS

/** Only if `isOver`: another page may have sent its own meanwhile */
export async function forgetSave(
  isOver: (save: PendingSave) => boolean
): Promise<void> {
  try {
    const save = await getStorageItem<PendingSave>(STORAGE_KEYS.PENDING_SAVE)
    if (save && isOver(save)) await clearStorageItem(STORAGE_KEYS.PENDING_SAVE)
  } catch (error) {
    console.warn('Could not forget a save:', error)
  }
}
