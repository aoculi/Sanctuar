// Authentication routes - handles /auth endpoints
import { zValidator } from '@hono/zod-validator'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { config } from '../config'
import { getClientKey } from '../libs/client-ip'
import { describeDevice } from '../libs/device'
import { ERROR_MESSAGES, ERROR_NAMES, logError } from '../libs/errors'
import {
  forgetAddresses,
  rememberAddress,
  rememberOnlyAddress
} from '../libs/known-addresses'
import { base64Bytes, createValidationErrorHandler } from '../libs/validation'
import {
  requireAuth,
  requireAuthForRefresh
} from '../middleware/auth.middleware'
import {
  rateLimitLogin,
  rateLimitPrelogin,
  rateLimitRefresh,
  rateLimitRegister,
  requireAuthForCredentials,
  requireAuthForRekey
} from '../middleware/rate-limit.middleware'
import * as sessionRepository from '../repositories/session.repository'
import {
  changePassword,
  deleteAccount,
  endOtherSessions,
  listSessions,
  loginUser,
  logoutUser,
  prelogin,
  refreshSession,
  registerUser,
  upgradeToLoginKey
} from '../services/auth.service'

const auth = new Hono()

export type AppType = typeof auth

const loginField = z
  .string()
  .min(
    config.validation.login.minLength,
    `Login must be at least ${config.validation.login.minLength} characters`
  )
  .max(
    config.validation.login.maxLength,
    `Login must not exceed ${config.validation.login.maxLength} characters`
  )
  .trim()

const passwordField = z
  .string()
  .min(
    config.validation.password.minLength,
    `Password must be at least ${config.validation.password.minLength} characters`
  )
  .max(
    config.validation.password.maxLength,
    `Password must not exceed ${config.validation.password.maxLength} characters`
  )

const loginKeyField = base64Bytes(32)
const kdfSaltField = base64Bytes(32)
const hkdfSaltField = base64Bytes(16)
// 24-byte nonce, 32-byte master key, 16-byte authentication tag
const wrappedMkField = base64Bytes(72)

const preloginSchema = z.object({ login: loginField })

/** Either the password or a login key, never both: see libs/login-key.ts */
function requireOneCredential(
  body: { password?: string; auth_key?: string },
  ctx: z.RefinementCtx
) {
  if (body.password === undefined && body.auth_key === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['password'],
      message: 'Password is required'
    })
  }
  if (body.password !== undefined && body.auth_key !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['password'],
      message: 'Do not send the password along with a login key'
    })
  }
}

const loginSchema = z
  .object({
    login: loginField,
    password: passwordField.optional(),
    auth_key: loginKeyField.optional()
  })
  .superRefine(requireOneCredential)
  .transform(({ login, password, auth_key }) =>
    auth_key !== undefined
      ? { login, loginKey: auth_key }
      : { login, password: password! }
  )

const registerSchema = z
  .object({
    login: loginField,
    auth_key: loginKeyField,
    kdf_salt: kdfSaltField,
    hkdf_salt: hkdfSaltField,
    password: z.undefined({ error: 'Do not send the password' }).optional()
  })
  .transform(({ login, auth_key, kdf_salt, hkdf_salt }) => ({
    login,
    loginKey: auth_key,
    kdfSalt: Buffer.from(kdf_salt, 'base64'),
    hkdfSalt: Buffer.from(hkdf_salt, 'base64')
  }))

const invalidInput = createValidationErrorHandler()

/** Earlier extensions register with the password, and show this message */
const registerErrorHandler: typeof invalidInput = (result, c) =>
  !result.success && result.data?.password && !result.data.auth_key
    ? c.json({ error: ERROR_MESSAGES.UPDATE_TO_SIGN_UP }, 400)
    : invalidInput(result, c)

const upgradeSchema = z.object({
  password: passwordField,
  auth_key: loginKeyField
})

const changePasswordFields = z.object({
  auth_key: loginKeyField,
  new_auth_key: loginKeyField,
  new_kdf_salt: kdfSaltField,
  wrapped_mk: wrappedMkField
})
// The new key comes from a new salt, so it always differs. If it does not, it was
// not made from the salt sent with it, and storing both would lock the user out for
// good.
const usesNewSalt = (body: { auth_key: string; new_auth_key: string }) =>
  body.new_auth_key !== body.auth_key
const newSaltError = {
  path: ['new_auth_key'],
  message: 'Must be derived with the new salt'
}
const changePasswordSchema = changePasswordFields.refine(
  usesNewSalt,
  newSaltError
)

const rekeySchema = changePasswordFields
  .extend({
    key_id: base64Bytes(16),
    previous_key_id: base64Bytes(16).nullable(),
    // Grows by less than 100 bytes with each change
    old_keys: z
      .string()
      .min(1)
      .max(64 * 1024)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Must be base64'),
    etag: z.string().min(1).max(256),
    manifest: z.object({
      version: z.number().int().min(2),
      nonce: z.string().min(1),
      ciphertext: z.string().min(1)
    })
  })
  .refine(usesNewSalt, newSaltError)

const deleteAccountSchema = z.object({ auth_key: loginKeyField })

// Ending all of them must be asked for, and not be what a missing ID means
const endSessionsSchema = z.union([
  z.object({
    auth_key: loginKeyField,
    session_id: z.string().min(1).max(64),
    all_others: z.undefined().optional()
  }),
  z.object({
    auth_key: loginKeyField,
    all_others: z.literal(true),
    session_id: z.undefined().optional()
  })
])

/**
 * Answer for errors that the auth service throws on purpose, 500 for others
 */
function authErrorResponse(c: Context, context: string, error: unknown) {
  if (error instanceof Error) {
    switch (error.name) {
      case ERROR_NAMES.UNAUTHORIZED:
        return c.json({ error: error.message }, 401)
      case ERROR_NAMES.FORBIDDEN:
        return c.json({ error: error.message }, 403)
      case ERROR_NAMES.CONFLICT:
        return c.json({ error: error.message }, 409)
      case ERROR_NAMES.BUSY:
        return c.json({ error: error.message }, 503, { 'Retry-After': '5' })
    }
  }
  logError(context, error)
  return c.json({ error: ERROR_MESSAGES.INTERNAL_SERVER_ERROR }, 500)
}

/**
 * POST /auth/prelogin
 *
 * Ask how an account logs in, before sending anything made from the password
 * - auth_scheme 2: derive the login key with the salt, then log in with it
 * - auth_scheme 1: the account was made before login keys. It logs in with its
 *   password, and can then be switched with POST /auth/upgrade
 * - Unknown logins get auth_scheme 2 and a salt that is always the same
 * - Rate limited: 20 per minute per IP
 *
 * A server could answer 1 to be sent the password, so a client must never fall
 * back to a password login without asking, or for an account it knows uses 2.
 *
 * Request body:
 *   - login: string
 *
 * Response 200:
 *   { "auth_scheme": 2, "salt": "<base64, 32 bytes>" }
 *   { "auth_scheme": 1, "salt": null }
 *
 * Errors:
 *   - 400: Invalid input
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 */
auth.post(
  '/prelogin',
  rateLimitPrelogin,
  zValidator('json', preloginSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      return c.json(await prelogin(c.req.valid('json').login), 200)
    } catch (error) {
      return authErrorResponse(c, 'Prelogin error', error)
    }
  }
)

/**
 * POST /auth/register
 *
 * Register a new user credential on the API
 * - The client makes the salts and derives the login key. The password is refused
 * - Also logs in, so that the limit on logins cannot refuse it right after
 * - Rate limited: 5 attempts per minute per IP
 *
 * Request body:
 *   - login: string (email or username; unique)
 *   - auth_key: base64, 32 bytes
 *   - kdf_salt: base64, 32 bytes, the salt auth_key was derived with
 *   - hkdf_salt: base64, 16 bytes
 *
 * Response 201: same as POST /auth/login, with "wrapped_mk": null. Only user_id,
 *   auth_scheme and kdf if the session could not be opened: log in then
 *
 * Errors:
 *   - 400: Invalid input
 *   - 409: Login already exists
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 *   - 503: Too many password checks in progress
 */
auth.post(
  '/register',
  rateLimitRegister,
  zValidator('json', registerSchema, registerErrorHandler),
  async (c) => {
    try {
      const account = await registerUser(c.req.valid('json'), describeDevice(c))
      if ('token' in account) {
        rememberAddress(account.user_id, getClientKey(c), 'signIn')
      }
      return c.json(account, 201)
    } catch (error) {
      return authErrorResponse(c, 'Registration error', error)
    }
  }
)

/**
 * POST /auth/login
 *
 * Verify password or login key and issue short-lived session
 * - Verifies credentials against stored hash
 * - Creates session and generates JWT token
 * - Returns KDF info and wrapped master key (if exists)
 * - Rate limited: 5 attempts per minute per IP, and 30 per login from all IPs
 *   together, which does not stop those that the owner uses
 *
 * Request body:
 *   - login: string (email or username)
 *   and either
 *   - auth_key: base64, 32 bytes (auth_scheme 2, see POST /auth/prelogin)
 *   or
 *   - password: string (auth_scheme 1)
 *
 * Response 200:
 *   {
 *     "user_id": "u_xxxxx",
 *     "auth_scheme": 2,
 *     "token": "<JWT>",
 *     "expires_at": 1730000000000,
 *     "created_at": 1730000000000,
 *     "kdf": {
 *       "algo": "argon2id",
 *       "salt": "<base64>",
 *       "m": 536870912,
 *       "t": 3,
 *       "p": 1
 *     },
 *     "wrapped_mk": "<base64>|null"
 *   }
 *
 * Errors:
 *   - 400: Invalid input
 *   - 401: Invalid credentials
 *   - 409: Password sent for an account with a login key
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 *   - 503: Too many password checks in progress
 */
auth.post(
  '/login',
  rateLimitLogin,
  zValidator('json', loginSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const session = await loginUser(c.req.valid('json'), describeDevice(c))
      rememberAddress(session.user_id, getClientKey(c), 'signIn')
      // Return session info and user data
      return c.json(session, 200)
    } catch (error) {
      return authErrorResponse(c, 'Login error', error)
    }
  }
)

/**
 * POST /auth/upgrade
 *
 * Switch the account from password to login key. The password is sent for the
 * last time. Salt, wrapped master key and sessions do not change.
 * - The client must first check that the key it derived from the password opens
 *   the wrapped master key. A login key made from a wrong salt would lock the
 *   user out for good.
 * - Sending the same login key again is a success
 * - Rate limited: 5 attempts per minute per session
 *
 * Auth: Authorization: Bearer <token>
 *
 * Request body:
 *   - password: string
 *   - auth_key: base64, 32 bytes
 *
 * Response 200:
 *   { "ok": true }
 *
 * Errors:
 *   - 400: Invalid input
 *   - 401: Invalid, expired, or revoked token
 *   - 403: Wrong password
 *   - 409: Account has another login key, or no wrapped master key yet
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 *   - 503: Too many password checks in progress
 */
auth.post(
  '/upgrade',
  requireAuthForCredentials,
  zValidator('json', upgradeSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const userId = (c.req.raw as any).userId as string
      const { password, auth_key } = c.req.valid('json')
      await upgradeToLoginKey(userId, password, auth_key)
      return c.json({ ok: true }, 200)
    } catch (error) {
      return authErrorResponse(c, 'Login upgrade error', error)
    }
  }
)

/**
 * POST /auth/password
 *
 * Change the password of an account with a login key
 * - The client makes a new salt, derives a new key and login key from the new
 *   password, and encrypts the same master key with the new key
 * - Everything is replaced at once, or nothing if anything changed meanwhile
 * - All sessions end. The answer is that of a login, with a new token.
 * - If the answer gets lost, log in with the new password, then with the old one
 * - Rate limited: 5 attempts per minute per session
 *
 * Auth: Authorization: Bearer <token>
 *
 * Request body:
 *   - auth_key: base64, 32 bytes, current login key
 *   - new_auth_key: base64, 32 bytes
 *   - new_kdf_salt: base64, 32 bytes, the salt new_auth_key was derived with
 *   - wrapped_mk: base64, nonce (24B) + ciphertext (48B)
 *
 * Response 200: same as POST /auth/login
 *
 * Errors:
 *   - 400: Invalid input
 *   - 401: Invalid, expired, or revoked token
 *   - 403: Wrong current login key
 *   - 409: Account still uses a password, has no wrapped master key yet, or was
 *          changed by another request at the same time
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 */
auth.post(
  '/password',
  requireAuthForCredentials,
  zValidator('json', changePasswordSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const body = c.req.valid('json')
      const result = await changePassword(
        {
          userId: (c.req.raw as any).userId as string,
          loginKey: body.auth_key,
          newLoginKey: body.new_auth_key,
          newKdfSalt: Buffer.from(body.new_kdf_salt, 'base64'),
          wrappedMk: Buffer.from(body.wrapped_mk, 'base64')
        },
        describeDevice(c)
      )
      rememberOnlyAddress(result.user_id, getClientKey(c))
      return c.json(result, 200)
    } catch (error) {
      return authErrorResponse(c, 'Password change error', error)
    }
  }
)

/**
 * POST /auth/rekey
 *
 * Change the password and the vault key, so that who knew the old password cannot
 * read what is saved from now on. Same as POST /auth/password, except that:
 * - wrapped_mk holds a new master key, and the client sends the vault encrypted with
 *   the key made from it, as its next version. The replaced one goes to the history
 * - The PINs of all devices are deleted here, as they open the old key
 * - From then on, a manifest is only accepted along with the key_id
 * - All of it happens in one transaction, or nothing does
 *
 * Not an option of POST /auth/password: an older server would ignore it, and store a
 * master key that does not open the vault.
 *
 * Request body: as POST /auth/password, and
 *   - key_id: base64, 16 bytes, names the new key
 *   - previous_key_id: the key_id of the account until then, or null
 *   - old_keys: base64, the keys before it, encrypted with it. Must include those of
 *     GET /vault/keys: it replaces them
 *   - etag: of the manifest that is replaced
 *   - manifest: { version, nonce, ciphertext }
 *
 * Response 200: same as POST /auth/login, and manifest_etag, the ETag of the new version
 *
 * Errors: as POST /auth/password, and
 *   - 409 with code "vault_changed": another device saved the vault meanwhile.
 *     Nothing was changed
 */
auth.post(
  '/rekey',
  requireAuthForRekey,
  zValidator('json', rekeySchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const body = c.req.valid('json')
      const result = await changePassword(
        {
          userId: (c.req.raw as any).userId as string,
          loginKey: body.auth_key,
          newLoginKey: body.new_auth_key,
          newKdfSalt: Buffer.from(body.new_kdf_salt, 'base64'),
          wrappedMk: Buffer.from(body.wrapped_mk, 'base64')
        },
        describeDevice(c),
        {
          keyId: body.key_id,
          previousKeyId: body.previous_key_id,
          oldKeys: body.old_keys,
          manifest: body.manifest,
          etag: body.etag
        }
      )
      rememberOnlyAddress(result.user_id, getClientKey(c))
      return c.json(result, 200)
    } catch (error) {
      const { name, message } = error as Error
      if (message === ERROR_MESSAGES.VAULT_CHANGED) {
        return c.json({ error: message, code: 'vault_changed' }, 409)
      }
      if (name === 'ValidationError') return c.json({ error: message }, 400)
      if (name === 'PayloadTooLargeError') {
        return c.json({ error: message }, 413)
      }
      return authErrorResponse(c, 'Vault key change error', error)
    }
  }
)

/**
 * POST /auth/delete
 *
 * Delete the account of a user with a login key: login, sessions, vault and all
 * items, at once. Only the random user ID is kept, so that devices still signed
 * in to the account can be told (401 with code "account_deleted").
 * - If the answer gets lost, sending it again gets that 401 if it had worked
 * - Rate limited: 5 attempts per minute per session, shared with password changes
 *
 * Auth: Authorization: Bearer <token>
 *
 * Request body:
 *   - auth_key: base64, 32 bytes, current login key
 *
 * Response 200:
 *   { "ok": true }
 *
 * Errors:
 *   - 400: Invalid input
 *   - 401: Invalid, expired, or revoked token, or account already deleted
 *   - 403: Wrong login key
 *   - 409: Account still uses a password, or its login changed at the same time
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error, nothing was deleted
 */
auth.post(
  '/delete',
  requireAuthForCredentials,
  zValidator('json', deleteAccountSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const userId = (c.req.raw as any).userId as string
      await deleteAccount(userId, c.req.valid('json').auth_key)
      forgetAddresses(userId)
      return c.json({ ok: true }, 200)
    } catch (error) {
      return authErrorResponse(c, 'Account deletion error', error)
    }
  }
)

/**
 * GET /auth/sessions
 *
 * List the user's sessions that are neither ended nor expired, last used first
 * - browser and os are names such as "Firefox" and "Linux", or null
 * - last_used_at is the last login or refresh, so up to an hour old for a device
 *   in use. null for sessions from before it was recorded
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200:
 *   {
 *     "sessions": [
 *       {
 *         "id": "s_xxxxx",
 *         "current": true,
 *         "browser": "Firefox",
 *         "os": "Linux",
 *         "created_at": 1730000000000,
 *         "last_used_at": 1730000000000
 *       }
 *     ]
 *   }
 *
 * Errors:
 *   - 401: Invalid, expired, or revoked token
 *   - 500: Server error
 */
auth.get('/sessions', requireAuth, async (c) => {
  try {
    const { userId, jwtId } = c.req.raw as any
    return c.json({ sessions: await listSessions(userId, jwtId) }, 200)
  } catch (error) {
    return authErrorResponse(c, 'Session list error', error)
  }
})

/**
 * POST /auth/sessions/end
 *
 * Sign out other devices. Needs the login key: with a stolen session alone, a
 * thief could otherwise keep the owner signed out.
 * - Rate limited: 5 attempts per minute per session, shared with password changes
 *
 * Auth: Authorization: Bearer <token>
 *
 * Request body:
 *   - auth_key: base64, 32 bytes, current login key
 *   and either
 *   - session_id: string, the session to end
 *   or
 *   - all_others: true, to end all sessions except the current one
 *
 * Response 200:
 *   { "ended": 2 }
 *   0 if the user has no such active session. Same answer for the sessions of
 *   other users
 *
 * Errors:
 *   - 400: Invalid input
 *   - 401: Invalid, expired, or revoked token
 *   - 403: Wrong login key
 *   - 409: Account still uses a password, its login or the current session changed
 *          at the same time, or this is the current session: use POST /auth/logout
 *   - 413: Request body too large
 *   - 429: Too many requests (rate limited)
 *   - 500: Server error
 */
auth.post(
  '/sessions/end',
  requireAuthForCredentials,
  zValidator('json', endSessionsSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      const { userId, jwtId } = c.req.raw as any
      const { auth_key, session_id } = c.req.valid('json')
      const ended = await endOtherSessions(userId, jwtId, auth_key, session_id)
      if (!session_id) rememberOnlyAddress(userId, getClientKey(c))
      return c.json({ ended }, 200)
    } catch (error) {
      return authErrorResponse(c, 'Session revocation error', error)
    }
  }
)

/**
 * DELETE /auth/sessions, DELETE /auth/sessions/:id
 *
 * Earlier versions of the extension end other sessions with these, without the
 * password. Always 403, and never removed: those versions take a 404 for "already
 * signed out", and would tell the user that a device lost access.
 */
const refuseToEndSessions = (c: Context) =>
  c.json({ error: ERROR_MESSAGES.UPDATE_TO_SIGN_OUT }, 403)
auth.delete('/sessions', requireAuth, refuseToEndSessions)
auth.delete('/sessions/:id', requireAuth, refuseToEndSessions)

/**
 * POST /auth/logout
 *
 * Invalidate current session (server-side revocation)
 * - Verifies Bearer token; an expired access token is accepted while the
 *   server session is valid, otherwise that session could still be refreshed
 * - Marks session as revoked in database
 * - Returns success confirmation
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200:
 *   {
 *     "ok": true
 *   }
 *
 * Errors:
 *   - 401: Missing or invalid token, or session already expired/revoked
 *   - 500: Server error
 */
auth.post('/logout', requireAuthForRefresh, async (c) => {
  try {
    // Get JWT ID from authenticated context (attached by middleware)
    const jwtId = (c.req.raw as any).jwtId as string

    // Revoke the session
    await logoutUser(jwtId)

    // Return success
    return c.json({ ok: true }, 200)
  } catch (error) {
    logError('Logout error', error)
    return c.json({ error: ERROR_MESSAGES.INTERNAL_SERVER_ERROR }, 500)
  }
})

/**
 * GET /auth/session
 *
 * Check if token is valid and not expired/revoked
 * - Verifies Bearer token
 * - Checks session is active and not revoked
 * - Returns user info and session validity
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200:
 *   {
 *     "user_id": "u_xxxxx",
 *     "valid": true,
 *     "expires_at": 1730000000000
 *   }
 *
 * Errors:
 *   - 401: Invalid, expired, or revoked token
 */
auth.get('/session', requireAuth, async (c) => {
  try {
    // Get user info from authenticated context (attached by middleware)
    const userId = (c.req.raw as any).userId as string
    const jwtId = (c.req.raw as any).jwtId as string

    // Get session details from repository
    const session = await sessionRepository.findSessionByJwtId(jwtId)

    if (!session) {
      return c.json(
        {
          error: 'Session not found'
        },
        401
      )
    }

    // Return session info
    return c.json(
      {
        user_id: userId,
        valid: true,
        expires_at: session.expiresAt
      },
      200
    )
  } catch (error) {
    logError('Session check error', error)
    return c.json({ error: ERROR_MESSAGES.INTERNAL_SERVER_ERROR }, 500)
  }
})

/**
 * POST /auth/refresh
 *
 * Refresh JWT token and extend session expiration
 * - Verifies current Bearer token
 * - Generates new JWT token with same jwtId
 * - Extends session expiration in database
 * - Returns new token and expiration
 * - Rate limited: 30 attempts per 5 minutes per session
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200:
 *   {
 *     "token": "<new JWT>",
 *     "expires_at": 1730000000000,
 *     "created_at": 1730000000000
 *   }
 *
 * Errors:
 *   - 401: Invalid, expired, or revoked token
 *   - 429: Too many refresh requests
 *   - 500: Server error
 */
auth.post('/refresh', requireAuthForRefresh, rateLimitRefresh, async (c) => {
  try {
    // Get user info from authenticated context
    const userId = (c.req.raw as any).userId as string
    const jwtId = (c.req.raw as any).jwtId as string

    // Refresh session through auth service
    const result = await refreshSession(jwtId, describeDevice(c))
    rememberAddress(userId, getClientKey(c), 'refresh')

    // Return new token and expiration
    return c.json(
      {
        token: result.token,
        expires_at: result.expiresAt,
        created_at: result.createdAt
      },
      200
    )
  } catch (error) {
    // Handle known errors
    if (error instanceof Error && error.name === ERROR_NAMES.UNAUTHORIZED) {
      // It ended since the check above: check again, for an answer with the code
      const refusal = await requireAuthForRefresh(c, async () => {})
      return refusal ?? c.json({ error: ERROR_MESSAGES.INVALID_SESSION }, 401)
    }

    logError('Token refresh error', error)
    return c.json({ error: ERROR_MESSAGES.INTERNAL_SERVER_ERROR }, 500)
  }
})

export default auth
