// Authentication service - handles user registration and login
import { nanoid } from 'nanoid'
import type { UserRow } from '../database/schema'
import type { Device } from '../libs/device'
import { formatKdfParams, formatWrappedMk } from '../libs/auth-helpers'
import {
  generateKdfParams,
  hashPassword,
  needsRehash,
  verifyAgainstNoUser,
  verifyPassword
} from '../libs/crypto'
import {
  createConflictError,
  createForbiddenError,
  createUnauthorizedError,
  ERROR_MESSAGES,
  logError
} from '../libs/errors'
import {
  generateToken,
  getAccessTokenExpirationTimestamp,
  getSessionExpirationTimestamp
} from '../libs/jwt'
import {
  AUTH_SCHEME,
  fakeKdfSalt,
  hashLoginKey,
  verifyLoginKey
} from '../libs/login-key'
import * as serverSecretRepository from '../repositories/server-secret.repository'
import * as sessionRepository from '../repositories/session.repository'
import * as devicePinRepository from '../repositories/device-pin.repository'
import * as userRepository from '../repositories/user.repository'
import * as vaultRepository from '../repositories/vault.repository'
import {
  newVaultId,
  prepareManifest,
  type UpsertManifestInput
} from './vault.service'

/** Proof that the user knows their password, depending on the auth scheme */
export type Credentials = { password: string } | { loginKey: string }

/** The extension makes the salts, because it needs kdfSalt for the login key */
export interface RegisterUserInput {
  login: string
  loginKey: string
  kdfSalt: Buffer
  hkdfSalt: Buffer
}

/** As for a login. Without a session if opening one failed: log in then */
export type RegisterUserOutput =
  | LoginUserOutput
  | Pick<LoginUserOutput, 'user_id' | 'auth_scheme' | 'kdf'>

export interface PreloginOutput {
  auth_scheme: number
  salt: string | null
}

export type LoginUserInput = { login: string } & Credentials

export interface ChangePasswordInput {
  userId: string
  loginKey: string
  newLoginKey: string
  newKdfSalt: Buffer
  wrappedMk: Buffer
}

/** For a change of the vault key along with the password */
export interface RekeyInput {
  keyId: string
  /** The key that the account has until then */
  previousKeyId: string | null
  oldKeys: string
  /** The vault, encrypted with the new key */
  manifest: UpsertManifestInput
  etag: string
}

export interface LoginUserOutput {
  user_id: string
  auth_scheme: number
  token: string
  expires_at: number
  created_at: number
  kdf: {
    algo: string
    salt: string
    m: number
    t: number
    p: number
  }
  wrapped_mk: string | null
  /** Names the vault key. Null as long as it is the first one of the account */
  key_id: string | null
  /** After a change of the vault key: the ETag of the version saved with it */
  manifest_etag?: string
}

export interface SessionOutput {
  id: string
  current: boolean
  browser: string | null
  os: string | null
  created_at: number
  last_used_at: number | null
}

export interface RefreshSessionOutput {
  token: string
  expiresAt: number
  createdAt: number
}

/**
 * Tell the extension how to log in to an account, before it sends anything
 * that depends on the password
 * - Accounts with a login key: the salt needed to derive it
 * - Accounts that still use a password: no salt, it comes with the login
 * - Unknown logins: the same answer as for an account with a login key
 */
export const prelogin = async (login: string): Promise<PreloginOutput> => {
  const user = await userRepository.findUserByLogin(login)
  const secret =
    await serverSecretRepository.getOrCreateServerSecret('prelogin_salt')
  const fakeSalt = fakeKdfSalt(secret, login)

  if (user?.authScheme === AUTH_SCHEME.PASSWORD) {
    return { auth_scheme: AUTH_SCHEME.PASSWORD, salt: null }
  }
  return {
    auth_scheme: AUTH_SCHEME.LOGIN_KEY,
    salt: (user?.kdfSalt ?? fakeSalt).toString('base64')
  }
}

/**
 * Register a new user
 * - Checks login availability
 * - Hashes the login key
 * - Adds the KDF parameters for client-side UEK derivation
 * - Stores user credentials securely
 * - Opens a session, so that no login is needed: the limit on logins could refuse
 *   it, and leave the user with an account that looks as if it was not created
 * @throws Error if login already exists or registration fails
 */
export const registerUser = async (
  input: RegisterUserInput,
  device: Device
): Promise<RegisterUserOutput> => {
  const { login, loginKey, kdfSalt, hkdfSalt } = input

  // Check if login already exists
  const exists = await userRepository.loginExists(login)
  if (exists) {
    throw createConflictError()
  }

  // Generate user ID
  const userId = `u_${nanoid(21)}`

  // KDF parameters for client-side UEK derivation
  const kdfParams = generateKdfParams({ salt: kdfSalt, hkdfSalt })

  // Get current timestamp
  const now = Date.now()

  // Insert user into database
  let user: UserRow | undefined
  try {
    user = await userRepository.createUser({
      userId,
      login,
      authScheme: AUTH_SCHEME.LOGIN_KEY,
      authHash: hashLoginKey(loginKey),
      kdfAlgo: kdfParams.algo,
      kdfSalt: kdfParams.saltBuffer,
      kdfM: kdfParams.m,
      kdfT: kdfParams.t,
      kdfP: kdfParams.p,
      hkdfSalt: kdfParams.hkdfSaltBuffer,
      createdAt: now,
      updatedAt: now
    })
  } catch (error) {
    // Another request registered the same login since the check above
    if (await userRepository.loginExists(login)) throw createConflictError()

    logError('User registration failed', error)
  }
  if (!user) throw new Error('Failed to register user')
  console.log(`User registered successfully: ${userId}`)

  try {
    const prepared = await prepareSession(userId, device)
    if (sessionRepository.createSession(prepared.session, user.authHash)) {
      return formatLogin(user, prepared)
    }
  } catch (error) {
    // The account exists, so this must not look like a failed registration
    logError('Opening a session after the registration failed', error)
  }
  return {
    user_id: userId,
    auth_scheme: user.authScheme,
    kdf: formatKdfParams(user)
  }
}

/**
 * Check the credentials of an existing user
 * @returns The auth_hash they match, or null if they are wrong
 * @throws ConflictError if a password is sent for an account with a login key
 */
async function checkCredentials(
  user: UserRow,
  credentials: Credentials
): Promise<string | null> {
  if ('loginKey' in credentials) {
    return user.authScheme === AUTH_SCHEME.LOGIN_KEY &&
      verifyLoginKey(user.authHash, credentials.loginKey)
      ? user.authHash
      : null
  }

  // There is no password hash to check against. Anyone can get this answer, but
  // it only says what registering with the same login says too.
  if (user.authScheme !== AUTH_SCHEME.PASSWORD) {
    throw createConflictError(ERROR_MESSAGES.LOGIN_KEY_REQUIRED)
  }

  const { password } = credentials
  // Constant-time compare via Argon2id
  if (!(await verifyPassword(user.authHash, password))) return null

  // Move hashes made with older cost parameters to the current ones
  if (needsRehash(user.authHash)) {
    try {
      const newHash = await hashPassword(password)
      const replaced = await userRepository.replaceUserAuthHash(
        user.userId,
        user.authHash,
        newHash
      )
      if (replaced) return newHash
    } catch (error) {
      // The old hash still works, so this can wait for the next login
      logError('Password rehash failed', error)
    }
  }
  return user.authHash
}

/** Make a session and its access token, without storing the session */
async function prepareSession(userId: string, device: Device) {
  const jwtId = `jti_${nanoid(21)}`
  const now = Date.now()
  const expiresAt = getAccessTokenExpirationTimestamp()
  const token = await generateToken(userId, jwtId)
  const session = {
    sessionId: `s_${nanoid(21)}`,
    userId,
    jwtId,
    expiresAt: getSessionExpirationTimestamp(),
    createdAt: now,
    lastUsedAt: now,
    browser: device.browser,
    os: device.os
  }
  return { session, token, expiresAt }
}

function formatLogin(
  user: UserRow,
  { session, token, expiresAt }: Awaited<ReturnType<typeof prepareSession>>
): LoginUserOutput {
  return {
    user_id: user.userId,
    auth_scheme: user.authScheme,
    token,
    expires_at: expiresAt,
    created_at: session.createdAt,
    kdf: formatKdfParams(user),
    wrapped_mk: formatWrappedMk(user),
    key_id: user.keyId
  }
}

/**
 * Login user and create session
 * - Verifies the password or login key against the stored hash
 * - Creates session and generates JWT token
 * - Returns user info, token, and KDF parameters
 * @throws UnauthorizedError if credentials are invalid
 * @throws ConflictError if a password is sent for an account with a login key
 */
export const loginUser = async (
  input: LoginUserInput,
  device: Device
): Promise<LoginUserOutput> => {
  // The stored hash can change while the password is being checked, for example
  // because another login moved it to new cost parameters. Check again then.
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = await userRepository.findUserByLogin(input.login)
    if (!user) {
      if ('password' in input) await verifyAgainstNoUser(input.password)
      throw createUnauthorizedError()
    }

    const authHash = await checkCredentials(user, input)
    if (!authHash) {
      console.log(`Login failed for user: ${user.userId}`)
      throw createUnauthorizedError()
    }

    const prepared = await prepareSession(user.userId, device)
    if (sessionRepository.createSession(prepared.session, authHash)) {
      console.log(`User logged in successfully: ${user.userId}`)
      return formatLogin(user, prepared)
    }
  }
  throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)
}

/**
 * Switch an account from password to login key
 *
 * This is the last time the password is sent. The salt, the wrapped master key
 * and the sessions stay the same. The extension must first check that the key
 * it derived opens the wrapped master key: with a login key made from a wrong
 * salt, nobody could log in to the account again.
 *
 * Sending the same login key again succeeds, for retries after a lost answer
 * and for a second device that upgrades at the same time.
 * @throws ForbiddenError if the password is wrong
 * @throws ConflictError if the account has another login key, or no wrapped
 *   master key to check the derived key with
 */
export const upgradeToLoginKey = async (
  userId: string,
  password: string,
  loginKey: string
): Promise<void> => {
  // As in loginUser: the hash can change while the password is being checked
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = await userRepository.findUserById(userId)
    if (!user) throw createForbiddenError()

    if (user.authScheme === AUTH_SCHEME.LOGIN_KEY) {
      if (verifyLoginKey(user.authHash, loginKey)) return
      throw createConflictError(ERROR_MESSAGES.ALREADY_UPGRADED)
    }
    if (!user.wmkCiphertext) {
      throw createConflictError(ERROR_MESSAGES.VAULT_NOT_INITIALIZED)
    }
    if (!(await verifyPassword(user.authHash, password))) {
      throw createForbiddenError()
    }

    const upgraded = await userRepository.upgradeUserToLoginKey(
      userId,
      user.authHash,
      hashLoginKey(loginKey)
    )
    if (upgraded) {
      console.log(`Account upgraded to login key: ${userId}`)
      return
    }
  }
  throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)
}

/**
 * Change the password of an account with a login key
 *
 * The extension encrypts the same master key with a key made from the new
 * password, so the vault itself does not change. All sessions end, including
 * the current one, which is replaced by the one in the result.
 * @param rekey - Change the vault key as well: `wrappedMk` is then a new master key,
 *   and the vault encrypted with it is saved as its next version. All of it happens
 *   in one transaction, or nothing does.
 * @throws ForbiddenError if the current login key is wrong
 * @throws ConflictError if the account still uses a password, has no wrapped
 *   master key yet, was changed by another request at the same time, or if the
 *   wrapped master key is still the old one
 */
export const changePassword = async (
  input: ChangePasswordInput,
  device: Device,
  rekey?: RekeyInput
): Promise<LoginUserOutput> => {
  const { userId, loginKey, newLoginKey, newKdfSalt, wrappedMk } = input

  const user = await userRepository.findUserById(userId)
  if (!user) throw createForbiddenError()
  if (user.authScheme !== AUTH_SCHEME.LOGIN_KEY) {
    throw createConflictError(ERROR_MESSAGES.UPGRADE_REQUIRED)
  }
  if (!verifyLoginKey(user.authHash, loginKey)) throw createForbiddenError()
  if (!user.wmkCiphertext) {
    throw createConflictError(ERROR_MESSAGES.VAULT_NOT_INITIALIZED)
  }

  // Still encrypted with the old password: the new one could never open it
  if (formatWrappedMk(user) === wrappedMk.toString('base64')) {
    throw createConflictError(ERROR_MESSAGES.WMK_NOT_REWRAPPED)
  }

  // `oldKeys` was then made without the latest of them. The key only changes along
  // with the login key, so this still holds in the transaction
  if (rekey && rekey.previousKeyId !== user.keyId) {
    throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)
  }

  // The ID is stored by the time it is compared
  const prepare =
    rekey && prepareManifest(rekey.manifest, rekey.etag, rekey.keyId)
  const prepared = await prepareSession(userId, device)
  let manifestEtag: string | undefined
  const updated = userRepository.replaceUserCredentials(
    userId,
    user.authHash,
    {
      authHash: hashLoginKey(newLoginKey),
      kdfSalt: newKdfSalt,
      wmkNonce: wrappedMk.subarray(0, 24),
      wmkCiphertext: wrappedMk.subarray(24),
      ...(rekey && { keyId: rekey.keyId, oldKeys: rekey.oldKeys })
    },
    prepared.session,
    rekey &&
      ((tx) => {
        const { manifest } = vaultRepository.saveManifestIn(
          tx,
          userId,
          newVaultId(),
          (current) => {
            if (current.etag !== rekey.etag) {
              throw createConflictError(ERROR_MESSAGES.VAULT_CHANGED)
            }
            return prepare!(current)
          }
        )
        manifestEtag = manifest.etag
        // Each of them opens the old key
        devicePinRepository.deleteDevicePinsIn(tx, userId)
      })
  )
  if (!updated) throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)

  console.log(`Password changed for user: ${userId}`)
  return {
    ...formatLogin(updated, prepared),
    ...(manifestEtag && { manifest_etag: manifestEtag })
  }
}

/**
 * Delete an account with a login key, and everything stored for it. Devices that
 * are still signed in to it learn about it at their next request.
 * @throws ForbiddenError if the login key is wrong
 * @throws ConflictError if the account still uses a password, or its login
 *   changed at the same time
 */
export const deleteAccount = async (
  userId: string,
  loginKey: string
): Promise<void> => {
  const user = await userRepository.findUserById(userId)
  if (!user) throw createForbiddenError()
  if (user.authScheme !== AUTH_SCHEME.LOGIN_KEY) {
    throw createConflictError(ERROR_MESSAGES.UPGRADE_REQUIRED)
  }
  if (!verifyLoginKey(user.authHash, loginKey)) throw createForbiddenError()

  if (!userRepository.deleteUserAccount(userId, user.authHash)) {
    throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)
  }
  console.log(`Account deleted: ${userId}`)
}

/**
 * List the sessions a user can still use
 * @param userId - User ID from the verified token
 * @param currentJwtId - JWT ID from the verified token
 */
export const listSessions = async (
  userId: string,
  currentJwtId: string
): Promise<SessionOutput[]> => {
  const sessions = await sessionRepository.findActiveSessionsByUserId(userId)
  // The JWT ID stays on the server: it is what a token is made of
  return sessions.map(({ jwtId, ...session }) => ({
    id: session.sessionId,
    current: jwtId === currentJwtId,
    browser: session.browser,
    os: session.os,
    created_at: session.createdAt,
    last_used_at: session.lastUsedAt
  }))
}

/**
 * Sign out other devices of an account with a login key
 * @param sessionId - The session to end. All but the current one if undefined
 * @throws ForbiddenError if the login key is wrong
 * @throws ConflictError if the account still uses a password, if its login or the
 *   current session changed at the same time, or for the current session, which
 *   logs out instead
 * @returns How many sessions were ended. 0 if the user has no such active session
 */
export const endOtherSessions = async (
  userId: string,
  currentJwtId: string,
  loginKey: string,
  sessionId?: string
): Promise<number> => {
  const user = await userRepository.findUserById(userId)
  if (!user) throw createForbiddenError()
  if (user.authScheme !== AUTH_SCHEME.LOGIN_KEY) {
    throw createConflictError(ERROR_MESSAGES.UPGRADE_REQUIRED)
  }
  if (!verifyLoginKey(user.authHash, loginKey)) throw createForbiddenError()

  const current = await sessionRepository.findSessionByJwtId(currentJwtId)
  if (sessionId !== undefined && current?.sessionId === sessionId) {
    throw createConflictError(ERROR_MESSAGES.USE_LOGOUT)
  }

  const ended = sessionRepository.revokeOtherSessions(
    userId,
    user.authHash,
    currentJwtId,
    sessionId
  )
  if (ended === undefined) {
    throw createConflictError(ERROR_MESSAGES.CREDENTIALS_CHANGED)
  }
  console.log(`${ended} other sessions ended for user: ${userId}`)
  return ended
}

/**
 * Logout user and revoke session
 * - Marks the session as revoked
 * @param jwtId - JWT ID from the verified token
 */
export const logoutUser = async (jwtId: string): Promise<void> => {
  try {
    // Revoke the session by JWT ID
    await sessionRepository.revokeSessionByJwtId(jwtId)

    console.log(`Session revoked: ${jwtId}`)
  } catch (error) {
    logError('Session revocation failed', error)
    throw new Error('Failed to revoke session')
  }
}

/**
 * Refresh session token and extend expiration
 * - Verifies session exists and is not revoked
 * - Generates new JWT token with same jwtId
 * - Updates session expiration in database
 * @param jwtId - JWT ID from the verified token
 * @throws Error if session is invalid or refresh fails
 */
export const refreshSession = async (
  jwtId: string,
  device: Device
): Promise<RefreshSessionOutput> => {
  // Get current session
  const session = await sessionRepository.findSessionByJwtId(jwtId)

  if (!session) {
    throw createUnauthorizedError()
  }

  if (session.revokedAt !== null) {
    throw createUnauthorizedError()
  }

  // Check if session has already expired
  if (session.expiresAt < Date.now()) {
    throw createUnauthorizedError()
  }

  const newSessionExpiresAt = getSessionExpirationTimestamp()
  const accessTokenExpiresAt = getAccessTokenExpirationTimestamp()
  const createdAt = Date.now()

  // Generate new JWT token with same jwtId and userId
  const token = await generateToken(session.userId, jwtId)

  try {
    await sessionRepository.updateRefreshedSession(jwtId, {
      expiresAt: newSessionExpiresAt,
      lastUsedAt: createdAt,
      ...device
    })

    console.log(`Session refreshed: ${jwtId}`)

    return {
      token,
      expiresAt: accessTokenExpiresAt,
      createdAt
    }
  } catch (error) {
    logError('Session refresh failed', error)
    throw new Error('Failed to refresh session')
  }
}
