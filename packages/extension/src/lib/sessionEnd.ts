/**
 * What happens on this device when the server refuses the session.
 *
 * If it says that the session is over (signed out from another device, password
 * changed, account gone), the copy of the vault is erased. If it gives no such
 * reason, it does not know the session, for example because it was started with an
 * empty or older database. This device may then hold the last copy: nothing is
 * erased, and lib/localCopy opens it. Servers of earlier versions never give a
 * reason, so they never make a device erase anything.
 *
 * A session that is in use but has reached its maximum length is treated the same
 * way, in other words: what is open stays open until the user signs in again.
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

/** `code` of a 401 for a session that started too long ago */
const TOO_OLD = 'session_too_old'

/**
 * Remember that the server does not accept the session with this token
 * @param refusal - Its answer, which may say that the session is too old
 */
export function markSessionUnknown(
  token: string,
  refusal?: unknown
): Promise<void> {
  const isTooOld = (refusal as { code?: unknown } | null)?.code === TOO_OLD
  return withSessionLock(async () => {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.token !== token) return
    if (session.unknownToServer && !!session.isTooOld === isTooOld) return
    if (!(await hasVaultCopy())) return
    const { isTooOld: _, ...known } = session
    await setStorageItem(STORAGE_KEYS.SESSION, {
      ...known,
      unknownToServer: true,
      ...(isTooOld ? { isTooOld } : {})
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
    const { unknownToServer: _, isTooOld: __, ...known } = session
    await setStorageItem(STORAGE_KEYS.SESSION, known)
    if (!(await hasVaultCopy())) await clearStorageItem(STORAGE_KEYS.SESSION)
  })
}

/** Call with the lock held */
async function erase(userId: string, reason: SessionEndReason): Promise<void> {
  // This device may be lost. Its PIN may stay, as the server gives its half only
  // to a signed-in device. But a PIN set up by an earlier version opens the vault
  // key, which may still be the current one, with what is on this device alone.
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
