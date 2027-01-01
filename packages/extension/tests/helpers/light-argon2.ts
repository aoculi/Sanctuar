import type { argon2id } from 'hash-wasm'

/**
 * Real Argon2id at a fraction of the memory, so unlock and PIN tests are fast.
 * The production cost is checked by unit/crypto/vault-compatibility.test.ts.
 *
 *   vi.mock('hash-wasm', async (importOriginal) =>
 *     withLightArgon2(await importOriginal())
 *   )
 */
export function withLightArgon2<T extends { argon2id: typeof argon2id }>(
  actual: T
): T {
  return {
    ...actual,
    argon2id: ((options) =>
      actual.argon2id({
        ...options,
        memorySize: 64
      })) as typeof argon2id
  }
}
