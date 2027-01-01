import { apiClient } from '@/lib/api'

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
    body: { login }
  }).then((r) => r.data)

export type RegisterResponse = {
  user_id: string
  kdf: KdfParams
}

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
    body: input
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
}

export const fetchLogin = (input: LoginInput) =>
  apiClient<LoginResponse>('/auth/login', {
    method: 'POST',
    body: input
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
    body: input
  }).then((r) => r.data)

export type ChangePasswordInput = {
  auth_key: string
  new_auth_key: string
  new_kdf_salt: string
  wrapped_mk: string
}

/** Ends all sessions. The answer holds a new one, like a login */
export const fetchChangePassword = (input: ChangePasswordInput) =>
  apiClient<LoginResponse>('/auth/password', {
    method: 'POST',
    body: input
  }).then((r) => r.data)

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
  apiClient<SessionResponse>('/auth/session').then((r) => r.data)

export const fetchRefreshToken = () =>
  apiClient<RefreshTokenResponse>('/auth/refresh', {
    method: 'POST'
  }).then((r) => r.data)
