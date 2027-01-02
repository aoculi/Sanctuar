/**
 * The copy of the vault on this device, when the server does not know the session
 * (see lib/sessionEnd) or was restored from an older backup. It may be the last one.
 */

import type { LoginResponse } from '@/api/auth-api'
import {
  fetchVaultKeys,
  fetchVaultManifest,
  fetchVersionEtag,
  putVaultManifest
} from '@/api/vault-api'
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
import { includesRevision } from '@/lib/lineage'
import {
  decryptManifest,
  hasStatus,
  isUnreadable,
  saveManifest,
  type EncryptedManifest
} from '@/lib/manifest'
import { findOldKey, openOldKeys } from '@/lib/oldKeys'
import { askAboutSession } from '@/lib/sessionCheck'
import { getSessionEnd, markSessionUnknown } from '@/lib/sessionEnd'
import { getStorageItem } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'
import { unlock, unwrapMasterKey } from '@/lib/unlock'
import { lockVault } from '@/lib/vaultLock'

export const LOCAL_COPY_ERRORS = {
  wrongPassword: 'Wrong password.',
  cannotOpen: 'This copy cannot be opened here. Nothing was deleted.',
  signedOut: 'You were signed out. Please sign in again.'
}

/** A sign-in was stopped, as it would have replaced the copy on this device */
export class LocalCopyKeptError extends Error {
  constructor(isOtherAccount = false) {
    super(
      isOtherAccount
        ? 'Sign-in stopped: this device still has the bookmarks of another account. Sign in to that account, or delete this copy first.'
        : 'Sign-in stopped: this server does not have the bookmarks that are on this device. Open and export them, or delete this copy, then sign in again.'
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
  /** Why there is no `encryptedManifest`, unless the server has none */
  fetchError?: unknown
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

async function openCopy(
  copy: StoredEncryptedManifest | null
): Promise<StoredManifestData | null> {
  if (!copy) return null
  try {
    const manifest = await decryptManifest(copy)
    return { manifest, etag: copy.etag, serverVersion: copy.version }
  } catch (error) {
    console.warn('Failed to open the local manifest:', error)
    return null
  }
}

export type OpenedVault = {
  /** null if neither the server's vault nor a copy on this device opens */
  data: StoredManifestData | null
  /** Already on this device. Do not store it again: a failed write would delete it */
  isStored: boolean
  isServerUnreadable: boolean
}

/**
 * Open the vault of the server, or the copy on this device if the server does not
 * have all of it, or has something that does not open.
 *
 * The server has fallen behind after restoring a backup. Go on with the copy then:
 * the next save merges them. If other devices have got the server past the version
 * of this one again, merge now, or their changes would not show until then.
 *
 * Call with the vault unlocked.
 * @param server - null if the server has no vault, or cannot be reached
 */
export async function openVaultData(
  server: EncryptedManifest | null
): Promise<OpenedVault> {
  const copy = await getCopy()
  const fromCopy = async (isServerUnreadable = false): Promise<OpenedVault> => {
    const data = await openCopy(copy)
    return { data, isStored: data !== null, isServerUnreadable }
  }
  if (!server) return fromCopy()
  if (copy && !hasCopy(server, copy)) {
    const opened = await fromCopy()
    if (opened.data) return opened
  }

  let manifest: ManifestV1
  try {
    manifest = await decryptManifest(server)
  } catch (error) {
    if (!isUnreadable(error)) throw error
    return fromCopy(true)
  }
  const fromServer: OpenedVault = {
    data: { manifest, etag: server.etag, serverVersion: server.version },
    isStored: false,
    isServerUnreadable: false
  }
  if (!copy) return fromServer

  const isIncluded = await includesRevision(
    { ...server, manifest },
    copy,
    fetchVersionEtag
  ).catch((error) => {
    console.warn('Could not compare the local manifest:', error)
    return false
  })
  if (isIncluded) return fromServer

  const local = await openCopy(copy)
  if (!local) return fromServer
  try {
    return {
      data: await mergeWithServer(local),
      isStored: false,
      isServerUnreadable: false
    }
  } catch (error) {
    console.warn('Could not merge the local manifest, continuing:', error)
    return { data: local, isStored: true, isServerUnreadable: false }
  }
}

async function mergeWithServer(
  local: StoredManifestData
): Promise<StoredManifestData> {
  const { manifest, etag, version } = await saveManifest(
    { ...local, baseSnapshot: local.manifest },
    {
      save: putVaultManifest,
      fetch: () => fetchVaultManifest(),
      fetchVersionEtag
    }
  )
  return { manifest, etag, serverVersion: version }
}

/**
 * Give the server what only the copy on this device has, as after a restored backup:
 * call before that copy is replaced. Call with the vault unlocked.
 * @returns What to store here instead, or null if the server has it all, or has
 *   nothing that opens
 * @throws if that is not certain
 */
export async function mergeLocalCopy(): Promise<StoredManifestData | null> {
  const copy = await getCopy()
  if (!copy) return null
  const server = await fetchVaultManifest().catch((error) => {
    if (hasStatus(error, 404)) return null
    throw error
  })
  if (!server) return null
  const manifest = await decryptManifest(server).catch((error) => {
    if (isUnreadable(error)) return null
    throw error
  })
  if (
    !manifest ||
    (await includesRevision({ ...server, manifest }, copy, fetchVersionEtag))
  ) {
    return null
  }
  const local = await openCopy(copy)
  return local && mergeWithServer(local)
}

/** Does this key open the copy? */
function opensWith(
  mak: Uint8Array,
  copy: StoredEncryptedManifest,
  userId: string
): boolean {
  try {
    const aad = new TextEncoder().encode(constructAadManifest(userId, userId))
    zeroize(
      decryptAEAD(
        base64ToUint8Array(copy.ciphertext),
        base64ToUint8Array(copy.nonce),
        mak,
        aad
      )
    )
    return true
  } catch {
    return false
  }
}

/**
 * Does the vault key of the new sign-in open this copy? `old` if only one from before
 * a password change on another device does.
 * @throws if the server could not be asked for the old ones
 */
async function opensCopy(
  { loginData, uek }: NewSignIn,
  copy: StoredEncryptedManifest
): Promise<'current' | 'old' | false> {
  const { user_id: userId, kdf, wrapped_mk: wrappedMk, token } = loginData
  if (!wrappedMk) return false

  const secrets: Uint8Array[] = []
  try {
    let mak: Uint8Array
    try {
      const mk = unwrapMasterKey(wrappedMk, uek, userId, userId)
      secrets.push(mk)
      const keys = deriveSubKeys(
        mk,
        base64ToUint8Array(kdf.hkdf_salt || kdf.salt)
      )
      secrets.push(keys.kek, keys.mak)
      mak = keys.mak
    } catch {
      return false
    }
    if (opensWith(mak, copy, userId)) return 'current'
    if (!loginData.key_id) return false

    const keys = await fetchVaultKeys(token)
    let old: string | null | undefined
    try {
      old =
        keys && findOldKey(openOldKeys(keys, mak, userId), copy.version)?.mak
    } catch {
      return false
    }
    if (!old) return false
    const oldMak = base64ToUint8Array(old)
    secrets.push(oldMak)
    return opensWith(oldMak, copy, userId) && 'old'
  } finally {
    zeroize(...secrets)
  }
}

/**
 * Call before a sign-in replaces what is stored, and before creating an account.
 * Passes if there is no copy here, if the server has what is in it, or if it knows
 * the session the copy belongs to. That is so when someone changes accounts, or
 * when the server only fell behind: then openVaultData() goes on with the copy.
 * @throws LocalCopyKeptError, or the error if the server did not say
 */
export async function protectLocalCopy(signIn?: NewSignIn): Promise<void> {
  const session = await getSession()
  const copy = await getCopy()
  if (!session?.token || !session.userId || !copy) return
  let isOtherVault = false
  const isSameUser = signIn?.loginData.user_id === session.userId
  if (signIn && isSameUser) {
    await whenCryptoReady()
    const opens = await opensCopy(signIn, copy)
    if (opens && hasCopy(signIn.encryptedManifest, copy)) return
    // One from before a password change cannot be merged, so it counts as another
    isOtherVault = opens !== 'current'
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
  // Nobody knows yet what the server has
  if (signIn?.fetchError && !isOtherVault && isSameUser) throw signIn.fetchError
  // Too old: the server does have that account
  const { isTooOld } = (await getSession()) ?? {}
  throw new LocalCopyKeptError(isTooOld && !isSameUser)
}
