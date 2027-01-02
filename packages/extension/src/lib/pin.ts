/**
 * PIN unlock
 *
 * A PIN has only a million values, so nothing on this device may allow trying
 * them: whoever copies the browser profile would find it. What opens the vault
 * key is made from two halves:
 *
 *   P     = Argon2id(PIN, salt)
 *   key   = HKDF(P + share)     opens the MAK stored here
 *   proof = HKDF(P)             gets the share from the server, which deletes it
 *                               after PIN_FAILED_ATTEMPTS_THRESHOLD wrong PINs
 *
 * P is also stored encrypted with the MAK. So after a password login, a new
 * share can be set up without asking for the PIN again.
 *
 * Protocol: packages/api/README.md, "PIN unlock".
 */

import { deletePinShare, fetchPinShare, putPinShare } from '@/api/pin-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { AEAD, KEY_DERIVATION, STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  deriveKey,
  deriveKeyId,
  encryptAEAD,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import { getCryptoEnv, whenCryptoReady } from '@/lib/cryptoEnv'
import { isUnexplainedRefusal } from '@/lib/sessionEnd'
import { withSessionLock } from '@/lib/sessionLock'
import {
  clearPinStore,
  clearStorageItem,
  clearUserLockState,
  getPinStore,
  getStorageItem,
  setPinStore,
  setStorageItem,
  type PinStoreData,
  type PinStoreV1,
  type PinStoreV2
} from '@/lib/storage'
import type { KeystoreData } from '@/lib/unlock'
import { OutdatedKeyError } from '@/lib/vaultLock'
import { argon2id } from 'hash-wasm'

// PIN-specific KDF parameters (lighter than password since PIN is shorter)
export const PIN_KDF = {
  parallelism: 1,
  iterations: 3,
  memorySize: 64 * 1024, // 64MB (lighter than password)
  hashLength: 32
}

/** The API counts to the same number: config.pin.maxAttempts */
export const PIN_FAILED_ATTEMPTS_THRESHOLD = 3

export const PIN_ERRORS = {
  wrongPin: 'Invalid PIN',
  needsPassword: 'Too many failed attempts. Please login with password.',
  offline: 'No connection to the server.',
  signedOut: 'You were signed out. Please sign in again.',
  unknownSession:
    'The server does not accept this session, so the PIN does not work now. Use your password.'
}

/** A wrong PIN. `attemptsLeft` is missing if the server did not count it */
export class WrongPinError extends Error {
  constructor(public readonly attemptsLeft?: number) {
    super(PIN_ERRORS.wrongPin)
    this.name = 'WrongPinError'
  }
}

/** The server's half is gone: only the password opens the vault now */
export class PinRevokedError extends Error {
  constructor() {
    super(PIN_ERRORS.needsPassword)
    this.name = 'PinRevokedError'
  }
}

/** The server's half, kept in memory while the browser runs */
export type HeldShare = { pinId: string; share: string }

async function hashPin(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  const hash = await argon2id({
    password: pin,
    salt,
    parallelism: PIN_KDF.parallelism,
    iterations: PIN_KDF.iterations,
    memorySize: PIN_KDF.memorySize,
    hashLength: PIN_KDF.hashLength,
    outputType: 'binary'
  })
  return hash as Uint8Array
}

function seal(plaintext: Uint8Array, key: Uint8Array, aadText: string): string {
  const aad = new TextEncoder().encode(aadText)
  const { nonce, ciphertext } = encryptAEAD(plaintext, key, aad)
  const combined = new Uint8Array(nonce.length + ciphertext.length)
  combined.set(nonce, 0)
  combined.set(ciphertext, nonce.length)
  return uint8ArrayToBase64(combined)
}

/** @throws if the key or the context is not the one it was sealed with */
function unseal(sealed: string, key: Uint8Array, aadText: string): Uint8Array {
  const bytes = base64ToUint8Array(sealed)
  return decryptAEAD(
    bytes.subarray(AEAD.nonceLen),
    bytes.subarray(0, AEAD.nonceLen),
    key,
    new TextEncoder().encode(aadText)
  )
}

const aadFor = (
  { userId, vaultId }: { userId: string; vaultId: string },
  label: 'pin_mak_v1' | 'pin_mak_v2' | 'pin_key_v2'
) => `${userId}|${vaultId}|${label}`

function deriveProof(pinKey: Uint8Array): string {
  const proof = deriveKey(pinKey, KEY_DERIVATION.pin_proof_info)
  const encoded = uint8ArrayToBase64(proof)
  zeroize(proof)
  return encoded
}

/** The key that needs both the PIN and the server's half */
function deriveMakKey(pinKey: Uint8Array, share: string): Uint8Array {
  const shareBytes = base64ToUint8Array(share)
  const both = new Uint8Array(pinKey.length + shareBytes.length)
  both.set(pinKey, 0)
  both.set(shareBytes, pinKey.length)
  const key = deriveKey(both, KEY_DERIVATION.pin_key_info)
  zeroize(both, shareBytes)
  return key
}

type NewPin = { pinStore: PinStoreV2; proof: string; share: string }

/** Nothing is stored or sent yet */
function makePin(
  pinKey: Uint8Array,
  mak: Uint8Array,
  store: Pick<PinStoreV2, 'salt' | 'aadContext' | 'userId' | 'vaultId'>
): NewPin {
  const sodium = getCryptoEnv()
  // A new id each time: if this fails halfway, the previous PIN still works
  const pinId = uint8ArrayToBase64(sodium.randombytes_buf(18))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
  const share = uint8ArrayToBase64(sodium.randombytes_buf(32))

  const makKey = deriveMakKey(pinKey, share)
  const sealKey = deriveKey(mak, KEY_DERIVATION.pin_seal_info)
  const pinStore: PinStoreV2 = {
    ...store,
    pinId,
    encryptedMak: seal(mak, makKey, aadFor(store, 'pin_mak_v2')),
    sealedPinKey: seal(pinKey, sealKey, aadFor(store, 'pin_key_v2')),
    version: 2
  }
  zeroize(makKey, sealKey)
  return { pinStore, proof: deriveProof(pinKey), share }
}

/** Give the server a new half, then store what belongs to it */
async function storePin(
  pinKey: Uint8Array,
  mak: Uint8Array,
  store: Pick<PinStoreV2, 'salt' | 'aadContext' | 'userId' | 'vaultId'>
): Promise<PinStoreV2> {
  const previous = await getPinStore(store.userId)
  const { pinStore, proof, share } = makePin(pinKey, mak, store)
  const { pinId } = pinStore
  const keyId = deriveKeyId(mak)

  await putPinShare(pinId, { proof, share })
  await withSessionLock(async () => {
    // If this device was signed out meanwhile, and the account maybe deleted,
    // nothing about it may be written
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (session?.userId !== store.userId) throw new Error(PIN_ERRORS.signedOut)
    // The password was changed meanwhile: this PIN would open the key from before
    if (session.keyId && session.keyId !== keyId) throw new OutdatedKeyError()
    await setPinStore(pinStore, store.userId)
    await holdShare({ pinId, share })
    await clearUserLockState(store.userId)
  })
  // A logout does not wait for the lock
  if (!(await getStorageItem(STORAGE_KEYS.SESSION))) await forgetShare()

  if (previous?.version === 2) deletePinShare(previous.pinId).catch(() => {})
  return pinStore
}

async function holdShare(held: HeldShare): Promise<void> {
  await setStorageItem(STORAGE_KEYS.PIN_SHARE, held).catch(() => {})
}

/** After this, a PIN unlock needs the server */
export function forgetShare(): Promise<void> {
  return clearStorageItem(STORAGE_KEYS.PIN_SHARE).catch(() => {})
}

/**
 * Set or replace the PIN. Needs the server.
 * @throws Error with a message for the user
 */
export async function setupPin(
  pin: string,
  keystoreData: KeystoreData,
  userId: string,
  vaultId: string
): Promise<PinStoreV2> {
  await whenCryptoReady()

  const salt = getCryptoEnv().randombytes_buf(32)
  const pinKey = await hashPin(pin, salt)
  const mak = base64ToUint8Array(keystoreData.mak)
  try {
    return await storePin(pinKey, mak, {
      salt: uint8ArrayToBase64(salt),
      aadContext: keystoreData.aadContext,
      userId,
      vaultId
    })
  } catch (error) {
    if (error instanceof Error) throw error
    throw new Error(
      (error as ApiError).status === -1
        ? PIN_ERRORS.offline
        : 'Failed to setup PIN'
    )
  } finally {
    zeroize(pinKey, mak)
  }
}

/**
 * Make the PIN usable again after a password login: the server may have deleted
 * its half. Does nothing without a PIN, or with one of an earlier version. Removes a
 * PIN that belongs to another vault key: the password was changed on another device.
 */
export async function renewPin(
  userId: string,
  keystoreData: KeystoreData
): Promise<void> {
  const pinStore = await getPinStore(userId)
  if (pinStore?.version !== 2) return
  await whenCryptoReady()

  const mak = base64ToUint8Array(keystoreData.mak)
  let pinKey: Uint8Array | undefined
  try {
    try {
      pinKey = openPinKey(pinStore, mak)
    } catch {
      await removePin(userId)
      return
    }
    await storePin(pinKey, mak, {
      salt: pinStore.salt,
      aadContext: pinStore.aadContext,
      userId: pinStore.userId,
      vaultId: pinStore.vaultId
    })
  } finally {
    zeroize(mak, pinKey)
  }
}

/**
 * The same PIN for the key that a password change makes. Store it along with the
 * new session, then call activateNewPin(). If that never happens, the next sign-in
 * with the password does it (see renewPin).
 * @returns null if it has to be set again: only the PIN itself opens one of an
 *   earlier version
 */
export function makePinForNewKey(
  pinStore: PinStoreData | null,
  oldMak: Uint8Array,
  newMak: Uint8Array
): NewPin | null {
  if (pinStore?.version !== 2) return null
  const { salt, aadContext, userId, vaultId } = pinStore
  let pinKey: Uint8Array | undefined
  try {
    pinKey = openPinKey(pinStore, oldMak)
    return makePin(pinKey, newMak, { salt, aadContext, userId, vaultId })
  } catch (error) {
    console.warn('Failed to take the PIN over:', error)
    return null
  } finally {
    zeroize(pinKey)
  }
}

/**
 * Give the server its half. Without it the PIN opens nothing, so it is removed if
 * that fails.
 * @returns Whether the PIN works
 */
export async function activateNewPin({
  pinStore: { pinId, userId },
  proof,
  share
}: NewPin): Promise<boolean> {
  try {
    await putPinShare(pinId, { proof, share })
    await clearUserLockState(userId)
    return true
  } catch (error) {
    console.warn('Failed to take the PIN over:', error)
    // Not one that was set meanwhile
    const stored = await getPinStore(userId)
    if (stored?.version !== 2 || stored.pinId === pinId) await removePin(userId)
    return false
  }
}

/** Remove the PIN from this device and its half from the server */
export async function removePin(userId: string): Promise<void> {
  const pinStore = await getPinStore(userId)
  await clearPinStore(userId)
  await clearUserLockState(userId)
  await forgetShare()
  // Useless without what was just deleted here, so it may stay if offline
  if (pinStore?.version === 2) deletePinShare(pinStore.pinId).catch(() => {})
}

function openPinKey(pinStore: PinStoreV2, mak: Uint8Array): Uint8Array {
  const sealKey = deriveKey(mak, KEY_DERIVATION.pin_seal_info)
  try {
    return unseal(
      pinStore.sealedPinKey,
      sealKey,
      aadFor(pinStore, 'pin_key_v2')
    )
  } finally {
    zeroize(sealKey)
  }
}

/** Compare a PIN with the one that was set, while the vault is unlocked */
export async function verifyPin(
  pin: string,
  pinStoreData: PinStoreData
): Promise<boolean> {
  await whenCryptoReady()
  if (pinStoreData.version !== 2) return verifyPinV1(pin, pinStoreData)

  const keystore = await getStorageItem<KeystoreData>(STORAGE_KEYS.KEYSTORE)
  if (!keystore) return false
  const mak = base64ToUint8Array(keystore.mak)
  const expected = openPinKey(pinStoreData, mak)
  const actual = await hashPin(pin, base64ToUint8Array(pinStoreData.salt))
  const isValid = getCryptoEnv().memcmp(actual, expected)
  zeroize(mak, expected, actual)
  return isValid
}

/** Get the server's half for a PIN, or the one in memory while offline */
async function getShare(pinId: string, proof: string): Promise<string> {
  try {
    const share = await fetchPinShare(pinId, proof)
    if (typeof share !== 'string') throw new Error(PIN_ERRORS.offline)
    await holdShare({ pinId, share })
    return share
  } catch (error) {
    const { status, message, details } = error as ApiError
    if (status === 403) {
      throw new WrongPinError(
        (details as { attempts_left?: number } | undefined)?.attempts_left
      )
    }
    // Not any 404: a wrong API address must not give up the PIN
    if (status === 404 && message === 'PIN not set') throw new PinRevokedError()
    // Offline, or the server does not know the session. Both allow the same few
    // tries, counted on this device
    if (status === -1 || isUnexplainedRefusal(error)) {
      const held = await getStorageItem<HeldShare>(STORAGE_KEYS.PIN_SHARE)
      if (held?.pinId === pinId) return held.share
      throw new Error(
        status === -1 ? PIN_ERRORS.offline : PIN_ERRORS.unknownSession
      )
    }
    throw error
  }
}

/**
 * Open the MAK with the PIN
 * @throws WrongPinError, PinRevokedError, ApiError, or Error if offline
 */
export async function openMakWithPin(
  pin: string,
  pinStoreData: PinStoreData
): Promise<Uint8Array> {
  await whenCryptoReady()
  if (pinStoreData.version !== 2) return openMakV1(pin, pinStoreData)

  const pinKey = await hashPin(pin, base64ToUint8Array(pinStoreData.salt))
  let makKey: Uint8Array | undefined
  try {
    const share = await getShare(pinStoreData.pinId, deriveProof(pinKey))
    makKey = deriveMakKey(pinKey, share)
    return unseal(
      pinStoreData.encryptedMak,
      makKey,
      aadFor(pinStoreData, 'pin_mak_v2')
    )
  } catch (error) {
    // Offline, with the half in memory: only the decryption tells
    if (makKey) throw new WrongPinError()
    throw error
  } finally {
    zeroize(pinKey, makKey)
  }
}

// PINs of earlier versions, until their first unlock replaces them

async function verifyPinV1(pin: string, store: PinStoreV1): Promise<boolean> {
  const actual = await hashPin(pin, base64ToUint8Array(store.pinHashSalt))
  const isValid = getCryptoEnv().memcmp(
    actual,
    base64ToUint8Array(store.pinHash)
  )
  zeroize(actual)
  return isValid
}

async function openMakV1(pin: string, store: PinStoreV1): Promise<Uint8Array> {
  const pinKey = await hashPin(pin, base64ToUint8Array(store.pinKeySalt))
  try {
    return unseal(store.encryptedMak, pinKey, aadFor(store, 'pin_mak_v1'))
  } catch {
    throw new WrongPinError()
  } finally {
    zeroize(pinKey)
  }
}
