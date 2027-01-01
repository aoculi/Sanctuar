// Cryptographic utilities for password hashing and salt generation
import { Algorithm, hash, verify } from '@node-rs/argon2'
import { config } from '../config'
import { withHashingMemory } from './hash-limiter'

/**
 * Generate a raw binary salt
 * @param length - Length of the salt in bytes (default: 32)
 * @returns Buffer containing random bytes
 */
export function generateSaltBuffer(length: number = 32): Buffer {
  const buffer = new Uint8Array(length)
  crypto.getRandomValues(buffer)
  return Buffer.from(buffer)
}

/**
 * Hash a password using Argon2id with AUTH parameters
 * This is used for server-side password verification
 * @param password - Plain text password
 * @param salt - Optional salt (will generate if not provided)
 * @returns PHC string format (includes algorithm, params, salt, and hash)
 */
export async function hashPassword(password: string): Promise<string> {
  const { memoryCost, timeCost, parallelism } = config.argon2.auth

  return withHashingMemory(memoryCost, () =>
    hash(password, {
      algorithm: Algorithm.Argon2id,
      memoryCost,
      timeCost,
      parallelism,
      outputLen: 32 // 32 bytes hash output
    })
  )
}

/**
 * Read the cost parameters stored in an Argon2id PHC string
 * @returns Parameters, or null if the string is not in the expected format
 */
function parseHashParams(phcString: string) {
  const match = phcString.match(/^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/)
  if (!match) return null
  return {
    memoryCost: Number(match[1]),
    timeCost: Number(match[2]),
    parallelism: Number(match[3])
  }
}

/**
 * Whether a stored hash uses other parameters than the current AUTH ones
 */
export function needsRehash(phcString: string): boolean {
  const params = parseHashParams(phcString)
  const { memoryCost, timeCost, parallelism } = config.argon2.auth
  return (
    !params ||
    params.memoryCost !== memoryCost ||
    params.timeCost !== timeCost ||
    params.parallelism !== parallelism
  )
}

/**
 * Verify a password against a stored Argon2id hash
 * @param hash - PHC string from database
 * @param password - Plain text password to verify
 * @returns True if password matches
 * @throws ServerBusyError if too many hashes are already waiting
 */
export async function verifyPassword(
  hash: string,
  password: string
): Promise<boolean> {
  const memoryCost =
    parseHashParams(hash)?.memoryCost ?? config.argon2.auth.memoryCost

  return withHashingMemory(memoryCost, async () => {
    try {
      return await verify(hash, password)
    } catch (error) {
      // Never log the password or hash
      console.error(
        'Password verification failed:',
        error instanceof Error ? error.message : 'Unknown error'
      )
      return false
    }
  })
}

/**
 * Do the work of a password verification without a user to check against, so
 * that a login for an unknown account takes as long as one with a bad password.
 * Accounts that still have a hash with older, higher cost parameters take
 * longer than both until their next login.
 */
export async function verifyAgainstNoUser(password: string): Promise<void> {
  const { memoryCost, timeCost, parallelism } = config.argon2.auth
  const salt = 'A'.repeat(22) // 16 zero bytes
  const digest = 'A'.repeat(43) // 32 zero bytes, which no password hashes to
  await verifyPassword(
    `$argon2id$v=19$m=${memoryCost},t=${timeCost},p=${parallelism}$${salt}$${digest}`,
    password
  )
}

/**
 * Generate KDF parameters for client-side UEK derivation
 * Returns the parameters that the client will use to derive their User Encryption Key
 * @param salts - Salts made by the client, if it already derived a key with them
 * @returns KDF parameters object
 */
export function generateKdfParams(salts?: { salt: Buffer; hkdfSalt: Buffer }): {
  algo: string
  salt: string
  m: number
  t: number
  p: number
  saltBuffer: Buffer
  hkdfSalt: string
  hkdfSaltBuffer: Buffer
} {
  const { memoryCost, timeCost, parallelism, saltLength, hkdfSaltLength } =
    config.argon2.kdf
  const saltBuffer = salts?.salt ?? generateSaltBuffer(saltLength)
  const hkdfSaltBuffer = salts?.hkdfSalt ?? generateSaltBuffer(hkdfSaltLength)

  return {
    algo: 'argon2id',
    salt: saltBuffer.toString('base64'),
    m: memoryCost,
    t: timeCost,
    p: parallelism,
    saltBuffer, // Return raw buffer for database storage
    hkdfSalt: hkdfSaltBuffer.toString('base64'),
    hkdfSaltBuffer // Return raw buffer for database storage
  }
}
