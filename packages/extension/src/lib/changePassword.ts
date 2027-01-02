/**
 * Changing the password, and the vault key with it: who knew the old password may
 * have the old key, and must not be able to read what is saved from now on.
 *
 * The server stores the vault encrypted with the new key along with the new
 * password, or neither. Without a server that can do that, or a vault that opens,
 * only the key that wraps the master key changes.
 *
 * Protocol and rules: packages/api/README.md, "Login keys" and "Vault key".
 */

import {
  fetchChangePassword,
  fetchLogout,
  fetchRekey,
  fetchSession,
  type ChangePasswordInput,
  type LoginResponse
} from '@/api/auth-api'
import {
  fetchVaultKeys,
  fetchVaultManifest,
  type VaultManifestResponse
} from '@/api/vault-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import {
  saveManifestData,
  type StoredEncryptedManifest
} from '@/components/hooks/providers/useManifestProvider'
import type { ApiError } from '@/lib/api'
import {
  AAD_LABELS,
  constructAadManifest,
  getPinStoreKey,
  KDF,
  STORAGE_KEYS
} from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  deriveKeyFromPassword,
  deriveKeyId,
  deriveLoginKey,
  deriveSubKeys,
  encryptAEAD,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'
import { mergeLocalCopy } from '@/lib/localCopy'
import { hasStatus } from '@/lib/manifest'
import { openOldKeys, sealOldKeys, type OldKey } from '@/lib/oldKeys'
import { removePin } from '@/lib/pin'
import { loginResponseToSession } from '@/lib/sessionBootstrap'
import { endSession, getSessionEnd } from '@/lib/sessionEnd'
import { withSessionLock } from '@/lib/sessionLock'
import {
  clearStorageItem,
  getPinStore,
  getStorageItem,
  setStorageItem,
  setStorageItems
} from '@/lib/storage'
import { unwrapMasterKey, wrapMasterKey } from '@/lib/unlock'
import { lockVault, replaceVaultKey } from '@/lib/vaultLock'

export const CHANGE_PASSWORD_ERRORS = {
  wrongPassword:
    'Wrong current password. If you just changed it, log out and sign in again.',
  signInAgain: 'Log out and sign in again, then retry.',
  unknownOutcome:
    'No answer from the server. Log out, then sign in with the new password, or the old one if that fails.',
  notPrepared:
    'Your bookmarks could not be prepared for the new password, so nothing was changed. Check your connection and try again.',
  vaultBusy:
    'Another device keeps saving bookmarks, so nothing was changed. Try again in a minute.'
}

/** How often to start over when another device saves the vault meanwhile */
const MAX_ATTEMPTS = 3

function toError(error: unknown): Error {
  const { status, message, code } = error as Partial<ApiError>
  if (code === 'vault_changed') {
    return new Error(CHANGE_PASSWORD_ERRORS.vaultBusy)
  }
  // Session ended, password changed elsewhere, or account not switched to a
  // login key yet: a new sign-in settles all of them
  if (status === 401 || status === 403 || status === 409) {
    return new Error(CHANGE_PASSWORD_ERRORS.signInAgain)
  }
  // The server may have made the change before the answer got lost. Not with a
  // 503, which means that it was too busy to try.
  if (status === -1 || (status && status >= 500 && status !== 503)) {
    return new Error(CHANGE_PASSWORD_ERRORS.unknownOutcome)
  }
  return new Error(message || 'Could not change the password')
}

/** Before anything was asked to change */
const toPrepareError = (error: unknown) =>
  hasStatus(error, 401)
    ? toError(error)
    : new Error(CHANGE_PASSWORD_ERRORS.notPrepared)

/** The vault of the server and the earlier keys, opened. The key is a secret */
type OpenVault = {
  encrypted: VaultManifestResponse
  plaintext: Uint8Array
  keyId: string | null
  oldKeys: OldKey[]
}

/**
 * @param token - The session lock is held, see lib/sessionLock
 * @returns null if the vault key cannot be changed: an older server, no vault, or
 *   one that does not open, and has to be repaired with the key it was made with
 * @throws ApiError. Never goes on without the earlier keys: they would be lost
 */
async function openServerVault(
  token: string,
  mak: Uint8Array,
  { userId, keyId }: { userId: string; keyId?: string | null }
): Promise<OpenVault | null> {
  const keys = await fetchVaultKeys(token)
  if (!keys) return null
  // The server has lost them, or does not tell
  if (keyId && keys.key_id !== keyId) {
    throw new Error('The earlier vault keys are missing')
  }
  const encrypted = await fetchVaultManifest(token).catch((error: ApiError) => {
    if (error.status === 404) return null
    throw error
  })
  if (!encrypted) return null
  try {
    return {
      encrypted,
      keyId: keys.key_id,
      oldKeys: openOldKeys(keys, mak, userId),
      plaintext: decryptAEAD(
        base64ToUint8Array(encrypted.ciphertext),
        base64ToUint8Array(encrypted.nonce),
        mak,
        manifestAad(userId)
      )
    }
  } catch (error) {
    console.warn('The vault key stays the same:', error)
    return null
  }
}

// The vault id is the user id, as in useQueryAuth
const manifestAad = (userId: string) =>
  new TextEncoder().encode(constructAadManifest(userId, userId))

/** The server cannot check any of this, and the old wrapped key is gone afterwards */
function assertOpens(actual: Uint8Array, expected: Uint8Array): void {
  const isSame =
    actual.length === expected.length &&
    actual.every((byte, index) => byte === expected[index])
  zeroize(actual)
  if (!isSame) throw new Error('Could not change the password')
}

export type PasswordChange = {
  /** False with an older server, or a vault that does not open */
  isKeyChanged: boolean
  /**
   * The PIN opened the old key. It is not taken over to the new one: the old key
   * also reveals the PIN to who has an old copy of the browser profile
   */
  isPinRemoved: boolean
}

/** The answer of the server, and what was sent */
type Changed = {
  response: LoginResponse & { manifest_etag?: string }
  newWrappedMk: string
  /** null if the vault key stays the same */
  manifest: Omit<StoredEncryptedManifest, 'etag'> | null
}

/** @throws Error with a message for the user */
export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<PasswordChange> {
  await whenCryptoReady()

  // Renews the access token if it has expired, which the requests below cannot
  await fetchSession().catch(() => {})

  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.userId || !session.kdf || !session.wrappedMk) {
    throw new Error(CHANGE_PASSWORD_ERRORS.signInAgain)
  }
  const { userId, kdf, wrappedMk } = session

  const secrets: Uint8Array[] = []
  const secret = (bytes: Uint8Array) => {
    secrets.push(bytes)
    return bytes
  }
  const wrap = (mk: Uint8Array, uek: Uint8Array) => {
    const wrapped = wrapMasterKey(mk, uek, userId, userId)
    assertOpens(unwrapMasterKey(wrapped, uek, userId, userId), mk)
    return wrapped
  }
  const deriveMak = (mk: Uint8Array, hkdfSalt: string) => {
    const { kek, mak } = deriveSubKeys(mk, base64ToUint8Array(hkdfSalt))
    zeroize(kek)
    return secret(mak)
  }

  try {
    const uek = secret(
      await deriveKeyFromPassword(currentPassword, base64ToUint8Array(kdf.salt))
    )
    let mk: Uint8Array
    try {
      mk = secret(unwrapMasterKey(wrappedMk, uek, userId, userId))
    } catch {
      throw new Error(CHANGE_PASSWORD_ERRORS.wrongPassword)
    }
    // As in unlock()
    const mak = deriveMak(mk, kdf.hkdf_salt || kdf.salt)

    const newSalt = crypto.getRandomValues(new Uint8Array(KDF.saltLen))
    const newKdfSalt = uint8ArrayToBase64(newSalt)
    const newUek = secret(await deriveKeyFromPassword(newPassword, newSalt))
    const newMk = secret(crypto.getRandomValues(new Uint8Array(32)))
    const newMak = deriveMak(newMk, kdf.hkdf_salt || newKdfSalt)
    const newKeyId = deriveKeyId(newMak)

    // The vault of the server is what gets the new key. Before that, give it what
    // only this device has, as the copy here is replaced
    try {
      const merged = await mergeLocalCopy()
      if (merged) await saveManifestData(merged)
    } catch (error) {
      console.warn('Could not prepare the vault:', error)
      throw toPrepareError(error)
    }

    const credentials = {
      auth_key: deriveLoginKey(uek),
      new_auth_key: deriveLoginKey(newUek),
      new_kdf_salt: newKdfSalt
    }

    /** @returns null if the vault key cannot be changed */
    const rekey = async (token: string): Promise<Changed | null> => {
      const vault = await openServerVault(token, mak, {
        userId,
        keyId: session.keyId
      }).catch((error) => {
        // Kept as it is, to find out below whether the session is over
        throw hasStatus(error, 401) ? error : toPrepareError(error)
      })
      if (!vault) return null
      const { encrypted, plaintext } = vault
      secret(plaintext)

      const { nonce, ciphertext } = encryptAEAD(
        plaintext,
        newMak,
        manifestAad(userId)
      )
      assertOpens(
        decryptAEAD(ciphertext, nonce, newMak, manifestAad(userId)),
        plaintext
      )
      const oldKeys = [
        ...vault.oldKeys,
        { mak: uint8ArrayToBase64(mak), until: encrypted.version }
      ]
      const manifest = {
        version: encrypted.version + 1,
        nonce: uint8ArrayToBase64(nonce),
        ciphertext: uint8ArrayToBase64(ciphertext)
      }
      const newWrappedMk = wrap(newMk, newUek)
      const response = await fetchRekey(token, {
        ...credentials,
        wrapped_mk: newWrappedMk,
        key_id: newKeyId,
        previous_key_id: vault.keyId,
        old_keys: sealOldKeys(oldKeys, newMak, userId),
        etag: encrypted.etag,
        manifest
      })
      return { response, newWrappedMk, manifest }
    }

    /** Try again if another device saves the vault meanwhile */
    const rekeyWithRetries = async (token: string): Promise<Changed | null> => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await rekey(token)
        } catch (error) {
          const isConflict = (error as ApiError).code === 'vault_changed'
          if (!isConflict || attempt === MAX_ATTEMPTS) throw error
        }
      }
    }

    const keepVaultKey = async (token: string): Promise<Changed> => {
      // The vault key would change with the salt, and the vault not open any more
      if (!kdf.hkdf_salt) throw new Error('Could not change the password')
      const input: ChangePasswordInput = {
        ...credentials,
        wrapped_mk: wrap(mk, newUek)
      }
      return {
        response: await fetchChangePassword(token, input),
        newWrappedMk: input.wrapped_mk,
        manifest: null
      }
    }

    // The change ends the session this browser is using. With the lock, another
    // page that notices does not sign out before the new session is stored.
    return await withSessionLock(async () => {
      const current = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
      const token = current?.token
      if (!token || current.wrappedMk !== wrappedMk) {
        throw new Error(CHANGE_PASSWORD_ERRORS.signInAgain)
      }

      const { response, newWrappedMk, manifest } = await rekeyWithRetries(token)
        .then((done) => done ?? keepVaultKey(token))
        .catch((error) => {
          const reason = getSessionEnd(error)
          // Waits for the lock, so it must not be awaited
          if (reason) endSession(token, reason).catch(() => {})
          throw error instanceof Error ? error : toError(error)
        })

      // Not an answer of the API, such as the page of a proxy: keep the session
      if (
        !response?.token ||
        response.user_id !== userId ||
        response.kdf?.salt !== newKdfSalt ||
        response.wrapped_mk !== newWrappedMk ||
        (manifest && response.key_id !== newKeyId)
      ) {
        throw new Error(CHANGE_PASSWORD_ERRORS.unknownOutcome)
      }

      const isSignedIn = async () => {
        const now = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
        if (now?.token && now.userId === userId) return true
        // Logged out meanwhile: do not sign in again
        fetchLogout(response.token).catch(() => {})
        return false
      }
      const result = { isKeyChanged: !!manifest, isPinRemoved: false }
      if (!(await isSignedIn())) return result
      if (!manifest) {
        await setStorageItem(
          STORAGE_KEYS.SESSION,
          loginResponseToSession(response, { hasLoginKey: true })
        )
        return result
      }

      const hadPin = !!(await getPinStore(userId))
      // First, as the old key must never be there along with the new session. If the
      // page closes before that is stored, the session left here is over: the next
      // request says so, and the new password opens the vault.
      await replaceVaultKey({
        mak: uint8ArrayToBase64(newMak),
        aadContext: {
          userId,
          vaultId: userId,
          wmkLabel: AAD_LABELS.wmk,
          manifestLabel: AAD_LABELS.manifest
        }
      }).catch(lockVault)
      if (!(await isSignedIn())) {
        await lockVault()
        return result
      }
      await storeWithNewKey(response, { ...manifest, key_id: newKeyId })
      return { ...result, isPinRemoved: hadPin }
    })
  } finally {
    zeroize(...secrets)
  }
}

/** Store the new session and vault, and drop the PIN, which opens the old key */
async function storeWithNewKey(
  response: LoginResponse & { manifest_etag?: string },
  manifest: Omit<StoredEncryptedManifest, 'etag'>
): Promise<void> {
  const userId = response.user_id
  const items: { [key: string]: AuthSession | null } = {
    // The server refuses what was sent before this
    [STORAGE_KEYS.PENDING_SAVE]: null,
    [STORAGE_KEYS.SESSION]: loginResponseToSession(response, {
      hasLoginKey: true
    }),
    [getPinStoreKey(userId)]: null
  }
  const copy: StoredEncryptedManifest = {
    ...manifest,
    etag: response.manifest_etag ?? null
  }
  try {
    await setStorageItems({ ...items, [STORAGE_KEYS.ENCRYPTED_MANIFEST]: copy })
  } catch (error) {
    // Most likely the storage quota. The server has the vault, and the copy here is
    // no longer of use: without it, the next page loads the vault from the server
    console.warn('Failed to store the encrypted manifest:', error)
    await clearStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)
    await setStorageItems(items)
  }
  // What else there is of it
  await removePin(userId).catch(() => {})
}
