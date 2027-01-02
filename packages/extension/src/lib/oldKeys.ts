/**
 * The vault keys (MAK) from before each password change. The server keeps them,
 * encrypted with the current one, so that earlier versions of the vault still open
 * (lib/vaultHistory).
 *
 * Someone may know an old key, which is why it was replaced. So an old key is only
 * accepted for the versions that were saved with it, and never for the vault itself.
 */

import type { VaultKeysResponse } from '@/api/vault-api'
import { AEAD, KEY_DERIVATION } from '@/lib/constants'
import {
  base64ToUint8Array,
  decryptAEAD,
  deriveKey,
  encryptAEAD,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'

export type OldKey = {
  /** base64 */
  mak: string
  /** The last version saved with it */
  until: number
}

const aadFor = (userId: string) =>
  new TextEncoder().encode(`${userId}|old_keys_v1`)

/** @returns base64 of nonce (24B) || ciphertext */
export function sealOldKeys(
  keys: OldKey[],
  mak: Uint8Array,
  userId: string
): string {
  const key = deriveKey(mak, KEY_DERIVATION.old_keys_info)
  const plaintext = new TextEncoder().encode(JSON.stringify(keys))
  const { nonce, ciphertext } = encryptAEAD(plaintext, key, aadFor(userId))
  const sealed = new Uint8Array(nonce.length + ciphertext.length)
  sealed.set(nonce, 0)
  sealed.set(ciphertext, nonce.length)
  zeroize(key, plaintext)
  return uint8ArrayToBase64(sealed)
}

/**
 * @param mak - The current key
 * @returns Oldest first. Empty if the key has never changed
 * @throws if the list does not open, or is missing although the key has changed
 */
export function openOldKeys(
  { key_id, old_keys }: VaultKeysResponse,
  mak: Uint8Array,
  userId: string
): OldKey[] {
  if (!old_keys) {
    if (key_id) throw new Error('The earlier vault keys are missing')
    return []
  }
  const key = deriveKey(mak, KEY_DERIVATION.old_keys_info)
  const sealed = base64ToUint8Array(old_keys)
  try {
    const plaintext = decryptAEAD(
      sealed.subarray(AEAD.nonceLen),
      sealed.subarray(0, AEAD.nonceLen),
      key,
      aadFor(userId)
    )
    const keys = JSON.parse(new TextDecoder().decode(plaintext)) as OldKey[]
    zeroize(plaintext)
    return keys
  } finally {
    zeroize(key)
  }
}

/** The key that a version was saved with, or undefined if it is the current one */
export const findOldKey = (keys: OldKey[], version: number) =>
  keys.find(({ until }) => version <= until)
