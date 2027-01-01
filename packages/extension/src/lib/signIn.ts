/**
 * Signing in and registering without sending the password.
 *
 * The password is stretched into the UEK, which opens the vault, and the login
 * key derived from the UEK is what the server gets. Protocol and rules:
 * packages/api/README.md, "Login keys".
 *
 * Accounts made before login keys still have to send their password once, to
 * be switched. The server says which accounts these are, and a dishonest one
 * could say so for any account. So the password is only sent after the user
 * agreed, never over an unencrypted connection, and never for an account known
 * to use a login key.
 */

import {
  AUTH_SCHEME,
  fetchLogin,
  fetchPrelogin,
  fetchRegister,
  fetchUpgrade,
  type LoginResponse
} from '@/api/auth-api'
import { createApiError, type ApiError } from '@/lib/api'
import { HKDF, KDF } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveLoginKey,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import {
  isLoginKeyAccount,
  rememberLoginKeyAccount
} from '@/lib/loginKeyAccounts'
import { getApiUrl } from '@/lib/storage'
import { isInsecureApiUrl } from '@/lib/validation'

export type Credentials = {
  login: string
  password: string
}

export type SignInInput = Credentials & {
  /** The user agreed to send the password one last time */
  allowPassword?: boolean
}

export type SignInResult = {
  loginData: LoginResponse
  /** Opens the vault. The caller wipes it */
  uek: Uint8Array
  /** Still uses a password: call switchToLoginKey() once the vault is open */
  needsSwitch: boolean
}

/** `details` of the error that asks the user before sending the password */
export const PASSWORD_CONSENT_REQUIRED = 'PASSWORD_CONSENT_REQUIRED'

/** Errors made here, not by the server */
const LOCAL_ERROR = -1

export const SIGN_IN_ERRORS = {
  serverTooOld:
    'This server does not support this version of Sanctuar. Update the server, or check its address in the settings.',
  invalidAnswer: 'The server sent an invalid answer. Nothing was changed.',
  passwordRequested:
    'This server asks for your password, but this account signs in without sending it. Nothing was sent. The server may have been restored from an old backup, or someone may be after your password.',
  insecureConnection:
    'This account has to send its password one last time, but the connection to your server is not encrypted. Nothing was sent. Use an https:// address in the settings.',
  loginTaken:
    'This email or username is already registered. If you just created this account, sign in instead.'
}

const localError = (message: string) => createApiError(LOCAL_ERROR, message)
const statusOf = (error: unknown) => (error as ApiError | null)?.status

/** Refuses salts of another length: a short one makes the password easier to guess */
function decodeKdfSalt(salt: unknown): Uint8Array {
  try {
    const bytes = base64ToUint8Array(salt as string)
    if (bytes.length === KDF.saltLen) return bytes
  } catch {
    // Not base64
  }
  throw localError(SIGN_IN_ERRORS.invalidAnswer)
}

/** How the account logs in: with a login key made with this salt, or a password */
async function lookUpLogin(login: string): Promise<{ salt: string } | null> {
  const answer = await fetchPrelogin(login).catch((error) => {
    throw statusOf(error) === 404
      ? localError(SIGN_IN_ERRORS.serverTooOld)
      : error
  })
  if (answer?.auth_scheme === AUTH_SCHEME.PASSWORD) return null
  if (answer?.auth_scheme === AUTH_SCHEME.LOGIN_KEY && answer.salt) {
    return { salt: answer.salt }
  }
  throw localError(SIGN_IN_ERRORS.invalidAnswer)
}

async function signInWithLoginKey(
  { login, password }: Credentials,
  salt: string
): Promise<SignInResult> {
  const uek = await deriveKeyFromPassword(password, decodeKdfSalt(salt))
  try {
    const loginData = await fetchLogin({ login, auth_key: deriveLoginKey(uek) })
    if (loginData.kdf.salt !== salt) {
      throw localError(SIGN_IN_ERRORS.invalidAnswer)
    }
    await rememberLoginKeyAccount(login)
    return { loginData, uek, needsSwitch: false }
  } catch (error) {
    zeroize(uek)
    throw error
  }
}

export async function signIn(input: SignInInput): Promise<SignInResult> {
  const { login, password, allowPassword } = input

  const account = await lookUpLogin(login)
  if (account) return signInWithLoginKey(input, account.salt)

  if (await isLoginKeyAccount(login)) {
    throw localError(SIGN_IN_ERRORS.passwordRequested)
  }
  if (isInsecureApiUrl(await getApiUrl())) {
    throw localError(SIGN_IN_ERRORS.insecureConnection)
  }
  if (!allowPassword) {
    throw createApiError(
      LOCAL_ERROR,
      'Your password has to be sent one last time',
      PASSWORD_CONSENT_REQUIRED
    )
  }

  let loginData: LoginResponse
  try {
    loginData = await fetchLogin({ login, password })
  } catch (error) {
    // Another device switched the account since the lookup
    const switched = statusOf(error) === 409 ? await lookUpLogin(login) : null
    if (switched) return signInWithLoginKey(input, switched.salt)
    throw error
  }
  const uek = await deriveKeyFromPassword(
    password,
    decodeKdfSalt(loginData.kdf.salt)
  )
  return { loginData, uek, needsSwitch: true }
}

/**
 * Switch an account from password to login key. Only call it with a login key
 * from the UEK that opened the vault: with any other, the user could never log
 * in again.
 * @returns false if it failed. The account still works as before, or the
 *   answer got lost: the next sign-in finds out either way.
 */
export async function switchToLoginKey(
  { login, password }: Credentials,
  token: string,
  loginKey: string
): Promise<boolean> {
  try {
    await fetchUpgrade(token, { password, auth_key: loginKey })
    await rememberLoginKeyAccount(login)
    return true
  } catch (error) {
    console.warn('Failed to switch the account to a login key:', error)
    return false
  }
}

/** Create an account that never sends its password, and sign in to it */
export async function registerAccount({
  login,
  password
}: Credentials): Promise<SignInResult> {
  // Older servers would only say that the password is missing
  await lookUpLogin(login)

  const kdfSalt = crypto.getRandomValues(new Uint8Array(KDF.saltLen))
  const hkdfSalt = crypto.getRandomValues(new Uint8Array(HKDF.saltLen))
  const salts = {
    kdf_salt: uint8ArrayToBase64(kdfSalt),
    hkdf_salt: uint8ArrayToBase64(hkdfSalt)
  }

  const uek = await deriveKeyFromPassword(password, kdfSalt)
  try {
    const auth_key = deriveLoginKey(uek)
    await fetchRegister({ login, auth_key, ...salts }).catch((error) => {
      throw statusOf(error) === 409
        ? createApiError(409, SIGN_IN_ERRORS.loginTaken)
        : error
    })
    await rememberLoginKeyAccount(login)

    const loginData = await fetchLogin({ login, auth_key })
    // The master key is about to be encrypted with this UEK: if the server
    // kept another salt, nothing could open it later
    if (
      loginData.kdf.salt !== salts.kdf_salt ||
      loginData.kdf.hkdf_salt !== salts.hkdf_salt
    ) {
      throw localError(SIGN_IN_ERRORS.invalidAnswer)
    }
    return { loginData, uek, needsSwitch: false }
  } catch (error) {
    zeroize(uek)
    throw error
  }
}
