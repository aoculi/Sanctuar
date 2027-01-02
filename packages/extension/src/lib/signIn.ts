/**
 * Signing in and registering without sending the password.
 *
 * The password is stretched into the UEK, which opens the vault, and the login
 * key derived from the UEK is what the server gets. Protocol and rules:
 * packages/api/README.md, "Login keys".
 *
 * Accounts made before login keys send their password at their next sign-in, and
 * are switched right after. The server says which accounts these are, and a
 * dishonest one could say so for any account. So the password is never sent
 * over an unencrypted connection, nor for an account that this device knows to
 * use a login key.
 */

import {
  AUTH_SCHEME,
  fetchLogin,
  fetchPrelogin,
  fetchRegister,
  fetchUpgrade,
  type LoginResponse,
  type RegisterResponse
} from '@/api/auth-api'
import { createApiError, formatWait, type ApiError } from '@/lib/api'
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

export type SignInResult = {
  loginData: LoginResponse
  /** Opens the vault. The caller wipes it */
  uek: Uint8Array
  /** Still uses a password: call switchToLoginKey() once the vault is open */
  needsSwitch: boolean
}

/** Errors made here, not by the server */
const LOCAL_ERROR = -1

export const SIGN_IN_ERRORS = {
  serverTooOld: 'This server needs an update to work with this version.',
  invalidAnswer: 'The server sent an invalid answer.',
  passwordRequested:
    'Sign-in stopped: the server asked for your password, which this account no longer sends.',
  insecureConnection:
    'This account needs an https:// server address to sign in.',
  loginTaken: 'Already registered. If this is you, sign in instead.'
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

export async function signIn(input: Credentials): Promise<SignInResult> {
  const { login, password } = input

  const account = await lookUpLogin(login)
  if (account) return signInWithLoginKey(input, account.salt)

  if (await isLoginKeyAccount(login)) {
    throw localError(SIGN_IN_ERRORS.passwordRequested)
  }
  if (isInsecureApiUrl(await getApiUrl())) {
    throw localError(SIGN_IN_ERRORS.insecureConnection)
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
 *
 * A failure is not reported: the account still works, and the next sign-in
 * tries again, or finds out that only the answer got lost.
 * @returns Whether the account is known to be switched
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

/** `code` of an error after which there is an account: signing in does the rest */
export const ACCOUNT_CREATED = 'account_created'

/** Registering again would only say that the login is taken */
export function accountCreatedError({
  status,
  retryAfter
}: ApiError): ApiError {
  const next = retryAfter
    ? `Wait ${formatWait(retryAfter)}, then sign in.`
    : 'Sign in to continue.'
  return {
    ...createApiError(status, `Your account was created. ${next}`),
    code: ACCOUNT_CREATED
  }
}

const hasSession = (answer: RegisterResponse): answer is LoginResponse =>
  !!answer?.token

/**
 * Create an account that never sends its password, and sign in to it
 * @throws ApiError, with the code ACCOUNT_CREATED if the account exists all the same
 */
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
    const answer = await fetchRegister({ login, auth_key, ...salts }).catch(
      (error) => {
        throw statusOf(error) === 409
          ? createApiError(409, SIGN_IN_ERRORS.loginTaken)
          : error
      }
    )
    await rememberLoginKeyAccount(login)

    const loginData = hasSession(answer)
      ? answer
      : await fetchLogin({ login, auth_key }).catch((error) => {
          throw accountCreatedError(error)
        })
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
