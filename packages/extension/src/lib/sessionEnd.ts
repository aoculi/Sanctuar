/**
 * What happens on this device when the server refuses the session.
 *
 * If it says that the session is over (signed out from another device, password
 * changed, account gone), the copy of the vault is erased. If it gives no such
 * reason, it does not know the session, for example because it was started with an
 * empty or older database. This device may then hold the last copy: nothing is
 * erased, and lib/localCopy opens it. Servers of earlier versions never give a
 * reason, so they never make a device erase anything.
 */

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { withSessionLock } from '@/lib/sessionLock'
import {
  clearStorageItem,
  getPinStore,
  getStorageItem,
  setStorageItem
} from '@/lib/storage'
import {
  clearAccountStorage,
  clearVaultStorage,
  hasVaultCopy
} from '@/lib/vaultLock'

const END_REASONS = [
  'session_revoked',
  'session_expired',
  'account_deleted'
] as const

/** `code` of a 401, see packages/api/README.md, "Authentication model" */
export type SessionEndReason = (typeof END_REASONS)[number]

/** Shown above the sign-in form until the next sign-in */
export type SignOutNotice = {
  reason: SessionEndReason
  /** Someone may have been editing something */
  vaultWasOpen: boolean
  pinWasRemoved: boolean
}

/** The reason, if this is an API error that says that the session is over */
export function getSessionEnd(error: unknown): SessionEndReason | null {
  const code = (error as { code?: unknown } | null)?.code
  return END_REASONS.find((reason) => reason === code) ?? null
}

/**
 * Was the token refused without saying that the session is over? The local copy
 * must stay, and may be used as if the server were out of reach.
 */
export function isUnexplainedRefusal(error: unknown): boolean {
  return (
    (error as { status?: unknown } | null)?.status === 401 &&
    !getSessionEnd(error)
  )
}

/** Remember that the server does not know the session with this token */
export function markSessionUnknown(token: string): Promise<void> {
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.token !== token || session.unknownToServer) return
    if (!(await hasVaultCopy())) return
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...session,
      unknownToServer: true
    })
    // A logout does not wait for the lock: do not bring its session back
    if (!(await hasVaultCopy())) await clearStorageItem(STORAGE_KEYS.SESSION)
  })
}

/** The server knows the session with this token after all */
export function markSessionKnown(token: string): Promise<void> {
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.token !== token || !session.unknownToServer) return
    const { unknownToServer: _, ...known } = session
    await setStorageItem(STORAGE_KEYS.SESSION, known)
    if (!(await hasVaultCopy())) await clearStorageItem(STORAGE_KEYS.SESSION)
  })
}

/** Call with the lock held */
async function erase(userId: string, reason: SessionEndReason): Promise<void> {
  // This device may be lost. Its PIN may stay, as the server gives its half only
  // to a signed-in device. But a PIN set up by an earlier version opens the vault
  // key, which never changes, with what is on this device alone.
  const removesPin =
    reason !== 'account_deleted' && (await getPinStore(userId))?.version === 1
  const notice: SignOutNotice = {
    reason,
    vaultWasOpen: !!(await getStorageItem(STORAGE_KEYS.KEYSTORE)),
    pinWasRemoved: removesPin
  }
  // First, so that it is there when the sign-in form appears
  await setStorageItem(STORAGE_KEYS.SIGN_OUT_NOTICE, notice).catch(() => {})

  if (reason === 'account_deleted') {
    await clearAccountStorage(userId)
  } else {
    await clearVaultStorage(removesPin ? { pinOf: userId } : {})
  }
}

/**
 * Sign this device out in every open page, and erase its copy of the vault
 * @param token - The token that was refused. If another one is stored by now, as
 *   after a new sign-in or a password change in another page, nothing happens.
 */
export function endSession(
  token: string,
  reason: SessionEndReason
): Promise<void> {
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.token !== token || !session.userId) return
    await erase(session.userId, reason)
  })
}

/** Erase everything about an account that was just deleted from this device */
export function forgetDeletedAccount(userId: string): Promise<void> {
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.userId === userId) await erase(userId, 'account_deleted')
    // Signed out meanwhile, or signed in to another account
    else await clearAccountStorage(userId, { keepVault: true })
  })
}
