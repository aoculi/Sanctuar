import type { argon2id } from 'hash-wasm'

/**
 * Real Argon2id at a fraction of the memory, so that tests are fast. The setup
 * files use it; unit/crypto/vault-compatibility.test.ts checks the real cost.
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
