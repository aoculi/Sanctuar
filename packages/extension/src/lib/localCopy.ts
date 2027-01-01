/**
 * The copy of the vault on this device, when the server does not know the session
 * (see lib/sessionEnd) or was restored from an older backup. It may be the last one.
 */

import type { LoginResponse } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type {
  StoredEncryptedManifest,
  StoredManifestData
} from '@/components/hooks/providers/useManifestProvider'
import { constructAadManifest, STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  deriveKeyFromPassword,
  deriveSubKeys,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { decryptManifest, type EncryptedManifest } from '@/lib/manifest'
import { askAboutSession } from '@/lib/sessionCheck'
import { getSessionEnd, markSessionUnknown } from '@/lib/sessionEnd'
import { getStorageItem } from '@/lib/storage'
import { resetLockTimer, unlock, unwrapMasterKey } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

export const LOCAL_COPY_ERRORS = {
  wrongPassword: 'Wrong password.',
  cannotOpen: 'This copy cannot be opened here. Nothing was deleted.',
  signedOut: 'You were signed out. Please sign in again.'
}

/** A sign-in was stopped, as it would have replaced the copy on this device */
export class LocalCopyKeptError extends Error {
  constructor() {
    super(
      'Sign-in stopped: this server does not have the bookmarks that are on this device. Open and export them, or delete this copy, then sign in again.'
    )
    this.name = 'LocalCopyKeptError'
  }
}

const getSession = () => getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
const getCopy = () =>
  getStorageItem<StoredEncryptedManifest>(STORAGE_KEYS.ENCRYPTED_MANIFEST)

/**
 * Open the copy with the password, without the server: what the last sign-in
 * left on disk to open the vault key is enough.
 * @throws Error with a message for the user. The vault stays locked then
 */
export async function openLocalCopy(
  password: string
): Promise<StoredManifestData> {
  await whenCryptoReady()
  const session = await getSession()
  const copy = await getCopy()
  // Without a wrapped key, unlock() would make a new one
  if (!session?.userId || !session.kdf || !session.wrappedMk || !copy) {
    throw new Error(LOCAL_COPY_ERRORS.cannotOpen)
  }
  const { userId, kdf, wrappedMk } = session

  const uek = await deriveKeyFromPassword(
    password,
    base64ToUint8Array(kdf.salt)
  )
  // First, or the next check of the idle time could lock the vault right away
  await resetLockTimer()
  try {
    // The vault id is the user id, as in useQueryAuth
    await unlock({ uek, userId, vaultId: userId, kdf, wrappedMk })
  } catch {
    throw new Error(LOCAL_COPY_ERRORS.wrongPassword)
  }

  try {
    const manifest = await decryptManifest(copy)
    // Logged out in another page meanwhile: the key must not come back
    if ((await getSession())?.userId !== userId) {
      throw new Error(LOCAL_COPY_ERRORS.signedOut)
    }
    return { manifest, etag: copy.etag, serverVersion: copy.version }
  } catch (error) {
    await lockVault().catch(() => {})
    throw (error as Error).message === LOCAL_COPY_ERRORS.signedOut
      ? error
      : new Error(LOCAL_COPY_ERRORS.cannotOpen)
  }
}

export type NewSignIn = {
  loginData: LoginResponse
  uek: Uint8Array
  encryptedManifest: EncryptedManifest | null
}

/** Does the server have this copy, or a later version? */
function hasCopy(
  server: EncryptedManifest | null,
  copy: StoredEncryptedManifest
): boolean {
  if (typeof server?.version !== 'number') return false
  return (
    server.version > copy.version ||
    (server.version === copy.version && server.etag === copy.etag)
  )
}

/**
 * Open the copy if the server has fallen behind it, as after restoring a backup.
 * Go on with it then, and do not store the server's: the next save merges them.
 * Call with the vault unlocked.
 * @returns null if the server has all of it, or if it does not open
 */
export async function openNewerCopy(
  server: EncryptedManifest | null
): Promise<StoredManifestData | null> {
  const copy = await getCopy()
  if (!copy || hasCopy(server, copy)) return null
  try {
    const manifest = await decryptManifest(copy)
    return { manifest, etag: copy.etag, serverVersion: copy.version }
  } catch (error) {
    console.warn('Failed to open the local manifest:', error)
    return null
  }
}

/** Does the vault key of the new sign-in open this copy? */
function opensCopy(
  { loginData, uek }: NewSignIn,
  copy: StoredEncryptedManifest
): boolean {
  const { user_id: userId, kdf, wrapped_mk: wrappedMk } = loginData
  if (!wrappedMk) return false

  const secrets: Uint8Array[] = []
  try {
    const mk = unwrapMasterKey(wrappedMk, uek, userId, userId)
    secrets.push(mk)
    const { kek, mak } = deriveSubKeys(
      mk,
      base64ToUint8Array(kdf.hkdf_salt || kdf.salt)
    )
    secrets.push(kek, mak)
    secrets.push(
      decryptAEAD(
        base64ToUint8Array(copy.ciphertext),
        base64ToUint8Array(copy.nonce),
        mak,
        new TextEncoder().encode(constructAadManifest(userId, userId))
      )
    )
    return true
  } catch {
    return false
  } finally {
    zeroize(...secrets)
  }
}

/**
 * Call before a sign-in replaces what is stored, and before creating an account.
 * Passes if there is no copy here, if the server has what is in it, or if it knows
 * the session the copy belongs to. That is so when someone changes accounts, or
 * when the server only fell behind: then openNewerCopy() goes on with the copy.
 * @throws LocalCopyKeptError, or the error if the server did not say
 */
export async function protectLocalCopy(signIn?: NewSignIn): Promise<void> {
  const session = await getSession()
  const copy = await getCopy()
  if (!session?.token || !session.userId || !copy) return
  let isOtherVault = false
  if (signIn?.loginData.user_id === session.userId) {
    await whenCryptoReady()
    isOtherVault = !opensCopy(signIn, copy)
    if (!isOtherVault && hasCopy(signIn.encryptedManifest, copy)) return
  }

  if (!session.unknownToServer) {
    try {
      await askAboutSession(session.userId)
      if (!isOtherVault) return
      // The account has lost its vault key. Offer to open the copy all the same
      await markSessionUnknown(session.token)
    } catch (error) {
      // Over, so the copy is gone
      if (getSessionEnd(error)) return
      if (!(await getSession())?.unknownToServer) throw error
    }
  }
  throw new LocalCopyKeptError()
}
