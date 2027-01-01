// Login keys: authentication without sending the password to the server
//
// The extension already derives a 32-byte key (UEK) from the password with
// Argon2id, to open the wrapped master key. The login key is a second key
// derived from it, which proves the password but cannot open anything:
//
//   UEK       = Argon2id(password, kdf_salt, 512 MiB, t=3, p=1)
//   login key = HKDF-SHA256(ikm = UEK, salt = none, info = "VAULT/AUTH v1", 32 bytes)
//
// Changing any of this locks out every account that uses a login key.
// tests/libs/login-key.test.ts has a test vector to check a client against.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Values of users.auth_scheme */
export const AUTH_SCHEME = {
  PASSWORD: 1,
  LOGIN_KEY: 2
} as const

const PREFIX = 'sha256$'

/**
 * Hash a login key for storage. A plain hash is enough, because the key is the
 * output of a 512 MiB Argon2id run: guessing it means guessing the password at
 * that cost, and the key itself has too many possible values to search.
 * @param loginKey - Login key, base64
 */
export function hashLoginKey(loginKey: string): string {
  const digest = createHash('sha256')
    .update(Buffer.from(loginKey, 'base64'))
    .digest('base64')
  return PREFIX + digest
}

/**
 * Compare a login key with a stored hash, in constant time
 */
export function verifyLoginKey(storedHash: string, loginKey: string): boolean {
  const expected = Buffer.from(storedHash)
  const actual = Buffer.from(hashLoginKey(loginKey))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * Salt to answer with for a login that does not exist. Always the same for the
 * same login, like a real one, and not recognisable without the secret.
 * @param secret - Server secret (see getOrCreateServerSecret)
 */
export function fakeKdfSalt(secret: Buffer, login: string): Buffer {
  return createHmac('sha256', secret).update(login).digest()
}
