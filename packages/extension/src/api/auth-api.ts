import { getUploadTime } from '@/api/vault-api'
import { apiClient } from '@/lib/api'

/** The server hashes the login key, and may have others waiting for that */
const HASHING_TIMEOUT_MS = 60_000

/**
 * KDF (Key Derivation Function) parameters
 */
export type KdfParams = {
  algo: string
  salt: string
  m: number
  t: number
  p: number
  hkdf_salt?: string | null
}

/** How an account logs in. 1: it sends its password, 2: a login key */
export const AUTH_SCHEME = {
  PASSWORD: 1,
  LOGIN_KEY: 2
} as const

export type PreloginResponse = {
  auth_scheme: number
  /** KDF salt, base64. null with auth_scheme 1 */
  salt: string | null
}

/** How the account logs in. A server could lie: see lib/signIn */
export const fetchPrelogin = (login: string) =>
  apiClient<PreloginResponse>('/auth/prelogin', {
    method: 'POST',
    body: { login },
    anonymous: true
  }).then((r) => r.data)

/** Without a token on older servers, or if opening a session failed: log in then */
export type RegisterResponse = Pick<LoginResponse, 'user_id' | 'kdf'> &
  Partial<LoginResponse>

export type RegisterInput = {
  login: string
  /** Login key, base64. New accounts never send a password */
  auth_key: string
  kdf_salt: string
  hkdf_salt: string
}

export const fetchRegister = (input: RegisterInput) =>
  apiClient<RegisterResponse>('/auth/register', {
    method: 'POST',
    body: input,
    anonymous: true,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

export type LoginInput = { login: string } & (
  | { auth_key: string }
  /** Only for accounts not switched yet */
  | { password: string }
)

export type LoginResponse = {
  user_id: string
  token: string
  expires_at: number
  created_at: number
  kdf: KdfParams
  wrapped_mk: string | null
  /**
   * Names the vault key (see deriveKeyId). null as long as it is the first one of
   * the account, missing on older servers
   */
  key_id?: string | null
}

export const fetchLogin = (input: LoginInput) =>
  apiClient<LoginResponse>('/auth/login', {
    method: 'POST',
    body: input,
    anonymous: true,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

export type UpgradeInput = {
  password: string
  auth_key: string
}

/** Switches the account from password to login key */
export const fetchUpgrade = (token: string, input: UpgradeInput) =>
  apiClient<{ ok: boolean }>('/auth/upgrade', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: input,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

export type ChangePasswordInput = {
  auth_key: string
  new_auth_key: string
  new_kdf_salt: string
  wrapped_mk: string
}

/**
 * Ends all sessions. The answer holds a new one, like a login.
 * Takes the token because it is called with the session lock held.
 */
export const fetchChangePassword = (
  token: string,
  input: ChangePasswordInput
) =>
  apiClient<LoginResponse>('/auth/password', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: input,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

export type RekeyInput = ChangePasswordInput & {
  key_id: string
  previous_key_id: string | null
  old_keys: string
  etag: string
  manifest: { version: number; nonce: string; ciphertext: string }
}

/**
 * Changes the password and the vault key. Like fetchChangePassword().
 * 409 with code `vault_changed`: another device saved meanwhile, nothing was done.
 */
export const fetchRekey = (token: string, input: RekeyInput) =>
  apiClient<LoginResponse & { manifest_etag: string }>('/auth/rekey', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: input,
    timeoutMs: HASHING_TIMEOUT_MS + getUploadTime(input.manifest.ciphertext)
  }).then((r) => r.data)

/** Deletes the account and everything the server stores for it */
export const fetchDeleteAccount = (input: { auth_key: string }) =>
  apiClient<{ ok: boolean }>('/auth/delete', {
    method: 'POST',
    body: input,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

export type ActiveSession = {
  id: string
  /** The one this request was made with */
  current: boolean
  browser: string | null
  os: string | null
  created_at: number
  /** Last sign-in or token refresh. null if not recorded yet */
  last_used_at: number | null
}

export const fetchActiveSessions = () =>
  apiClient<{ sessions: ActiveSession[] }>('/auth/sessions').then(
    (r) => r.data.sessions
  )

/** One other device, or all but this one */
export type EndSessionsTarget = { session_id: string } | { all_others: true }

/**
 * Signs out other devices. 0 if there was nothing left to end. Servers of earlier
 * versions answer 404
 */
export const fetchEndSessions = (
  input: { auth_key: string } & EndSessionsTarget
) =>
  apiClient<{ ended: number }>('/auth/sessions/end', {
    method: 'POST',
    body: input,
    timeoutMs: HASHING_TIMEOUT_MS
  }).then((r) => r.data)

/** Any answer will do: this only asks whether the server can be reached */
export const fetchServerRoot = () =>
  apiClient('/', { anonymous: true, timeoutMs: 8_000 })

/** Takes the token because the stored session is already gone by then */
export const fetchLogout = (token: string) =>
  apiClient('/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    keepalive: true
  })

export type SessionResponse = {
  user_id: string
  valid: boolean
  expires_at: number
}

export type RefreshTokenResponse = {
  token: string
  expires_at: number
  created_at: number
}

export const fetchSession = () =>
  apiClient<SessionResponse>('/auth/session', {
    timeoutMs: 10_000
  }).then((r) => r.data)

export const fetchRefreshToken = () =>
  apiClient<RefreshTokenResponse>('/auth/refresh', {
    method: 'POST',
    // The page waits for it before it shows anything
    timeoutMs: 10_000
  }).then((r) => r.data)
