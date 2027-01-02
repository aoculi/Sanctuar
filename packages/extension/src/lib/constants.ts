/**
 * Hardcoded security constants for the vault system (Milestone 1)
 * Based on Proton-level security with libsodium and HKDF
 */

/**
 * Format Documentation
 *
 * ============================================================================
 * KDF FOR UEK (User Encryption Key)
 * ============================================================================
 * Algorithm: Argon2id
 * Parameters:
 *   - salt: Provided by server in kdf.salt (base64 encoded, 32 bytes when decoded)
 *   - m: Memory cost parameter from server (kdf.m)
 *   - t: Time cost parameter from server (kdf.t)
 *   - p: Parallelism parameter from server (kdf.p)
 * Output: UEK (32 bytes)
 *
 * Usage: Derive UEK from password using server-provided KDF parameters
 *
 * ============================================================================
 * WMK (Wrapped Master Key) Format
 * ============================================================================
 * Format: Single base64 string
 * Structure: nonce(24B) || ciphertext (AEAD tag included at end)
 *
 * Decoding:
 *   1. Decode base64 to get binary data
 *   2. Extract nonce: first 24 bytes
 *   3. Extract ciphertext: remaining bytes (includes AEAD authentication tag)
 *
 * Encryption Details:
 *   - Algorithm: XChaCha20-Poly1305 (AEAD)
 *   - Key: UEK (32 bytes)
 *   - Nonce: 24 bytes (random, included in WMK)
 *   - AAD: See AAD_WMK format below
 *
 * ============================================================================
 * AAD (Additional Authenticated Data) Labels
 * ============================================================================
 * Format: UTF-8 encoded string
 *
 * AAD_WMK (for Wrapped Master Key):
 *   Format: user_id + "|" + vault_id + "|wmk_v1"
 *   Example: "user123|vault456|wmk_v1"
 *   Important: This string must be constant and versioned. Keep version in label.
 *
 * AAD_MANIFEST (for Manifest):
 *   Format: user_id + "|" + vault_id + "|manifest_v1"
 *   Example: "user123|vault456|manifest_v1"
 *   Important: This string must match when encrypting and decrypting.
 *
 * Note: Always use the exact format above. The separator is "|" (pipe character).
 *       Version labels (wmk_v1, manifest_v1) should be updated when format changes.
 */

export const KDF = {
  algo: 'argon2id' as const,
  opslimit: 'MODERATE' as const,
  memlimit: 'MODERATE' as const,
  outLen: 32, // bytes
  saltLen: 32 // bytes
}

export const HKDF = {
  saltLen: 16, // bytes - separate salt for HKDF
  keyLen: 32 // bytes - output key length
}

export const AEAD = {
  algo: 'xchacha20poly1305' as const,
  nonceLen: 24 // bytes
}

export const AAD_LABELS = {
  manifest: 'manifest_v1' as const,
  wmk: 'wmk_v1' as const
}

/**
 * Construct AAD string for WMK (Wrapped Master Key)
 * Format: user_id + "|" + vault_id + "|wmk_v1"
 */
export function constructAadWmk(userId: string, vaultId: string): string {
  return `${userId}|${vaultId}|wmk_v1`
}

/**
 * Construct AAD string for Manifest
 * Format: user_id + "|" + vault_id + "|manifest_v1"
 */
export function constructAadManifest(userId: string, vaultId: string): string {
  return `${userId}|${vaultId}|manifest_v1`
}

export const KEY_DERIVATION = {
  kek_info: 'VAULT/KEK v1',
  mak_info: 'VAULT/MAK v1',
  /** Changing it locks every account with a login key out */
  auth_info: 'VAULT/AUTH v1',
  pin_proof_info: 'VAULT/PIN-PROOF v1',
  pin_key_info: 'VAULT/PIN-KEY v1',
  pin_seal_info: 'VAULT/PIN-SEAL v1',
  key_id_info: 'VAULT/KEY-ID v1',
  old_keys_info: 'VAULT/OLD-KEYS v1'
}

// Storage keys. All in chrome.storage.local, on disk, except SESSION_AREA_KEYS
export const STORAGE_KEYS = {
  SETTINGS: 'settings',
  SESSION: 'session',
  KEYSTORE: 'keystore', // The vault key. Present = unlocked
  PIN_SHARE: 'pin_share', // The server's half of the PIN unlock, for auto-locks while offline (see lib/pin)
  LAST_ACTIVITY: 'last_activity', // When the unlocked vault was last used (see lib/idleLock)
  ENCRYPTED_MANIFEST: 'encrypted_manifest', // The only local copy of the manifest
  PENDING_SAVE: 'pending_save', // The last save, until it is known how it ended (see lib/pendingSave)
  API_URL: 'api_url', // Global API URL setting (not user-specific)
  SIGN_OUT_NOTICE: 'sign_out_notice', // Why the server ended the session (see lib/sessionEnd), until the next sign-in
  LAST_SESSION_CHECK: 'last_session_check', // When the background last asked the server about the session
  LAST_COLLECTION: 'last_collection', // Collection id picked on the last save from the popup (an opaque id, no names)
  LIBRARY_SORT: 'library_sort' // How the library lists are sorted (see lib/bookmarkSort)
} as const

/**
 * Kept in chrome.storage.session: in memory, never on disk, and gone when the
 * browser closes, which locks the vault
 */
export const SESSION_AREA_KEYS: readonly string[] = [
  STORAGE_KEYS.KEYSTORE,
  STORAGE_KEYS.PIN_SHARE,
  STORAGE_KEYS.LAST_ACTIVITY
]

/**
 * Written to disk by earlier versions: the vault key, the decrypted manifest,
 * its metadata and a lock flag
 */
export const LEGACY_LOCAL_KEYS = [
  'keystore',
  'manifest',
  'manifest_meta',
  'is_locked'
]

export function getSettingsKey(userId: string): string {
  return `${STORAGE_KEYS.SETTINGS}:${userId}`
}

export function getPinStoreKey(userId: string): string {
  return `pin_store:${userId}`
}

/** See lib/loginKeyAccounts. `id` does not contain the login */
export function getLoginKeyAccountKey(id: string): string {
  return `login_key_account:${id}`
}

export function getLockStateKey(userId: string): string {
  return `lock_state:${userId}`
}

// Auto-lock timer constants
export const DEFAULT_AUTO_LOCK_TIMEOUT = '20min'
export const DEFAULT_AUTO_LOCK_TIMEOUT_MS = 20 * 60 * 1000 // 20 minutes in milliseconds

// Token refresh constants
export const MIN_REFRESH_INTERVAL = 60 * 1000 * 2 // Minimum 2 minute between refresh attempts
