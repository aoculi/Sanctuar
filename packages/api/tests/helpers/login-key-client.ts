// What the extension does with a password, with a cheap Argon2 and another
// cipher, so that tests can follow a master key through a whole login history
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes
} from 'node:crypto'
import { Algorithm, hashRaw } from '@node-rs/argon2'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

export const newKdfSalt = () => b64(randomBytes(32))
export const newHkdfSalt = () => b64(randomBytes(16))
export const randomLoginKey = () => b64(randomBytes(32))
export const randomWrappedMk = () => b64(randomBytes(72))

/** Body to register with, and a login key that no password belongs to */
export const newAccount = (login: string) => ({
  login,
  auth_key: randomLoginKey(),
  kdf_salt: newKdfSalt(),
  hkdf_salt: newHkdfSalt()
})

export function deriveLoginKey(uek: Uint8Array): string {
  const key = hkdfSync('sha256', uek, new Uint8Array(0), 'VAULT/AUTH v1', 32)
  return b64(new Uint8Array(key))
}

export async function deriveKeys(password: string, kdfSalt: string) {
  const uek = await hashRaw(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 1024,
    timeCost: 1,
    parallelism: 1,
    outputLen: 32,
    salt: Buffer.from(kdfSalt, 'base64')
  })
  return { uek, loginKey: deriveLoginKey(uek) }
}

/** Nonce (24 bytes) + ciphertext and tag (48 bytes), like the real one */
export function wrapMasterKey(masterKey: Buffer, uek: Uint8Array): string {
  const nonce = randomBytes(24)
  const cipher = createCipheriv('aes-256-gcm', uek, nonce.subarray(0, 12), {
    authTagLength: 16
  })
  return b64(
    Buffer.concat([
      nonce,
      cipher.update(masterKey),
      cipher.final(),
      cipher.getAuthTag()
    ])
  )
}

/** @throws if the key is not the one the master key was wrapped with */
export function unwrapMasterKey(wrappedMk: string, uek: Uint8Array): Buffer {
  const bytes = Buffer.from(wrappedMk, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', uek, bytes.subarray(0, 12), {
    authTagLength: 16
  })
  decipher.setAuthTag(bytes.subarray(56))
  return Buffer.concat([
    decipher.update(bytes.subarray(24, 56)),
    decipher.final()
  ])
}
