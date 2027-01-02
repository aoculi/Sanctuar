// Error constants and helpers for consistent error handling

export const ERROR_MESSAGES = {
  INVALID_CREDENTIALS: 'Invalid credentials',
  LOGIN_EXISTS: 'Login already exists',
  // Shown as is by extension versions that only know password logins
  LOGIN_KEY_REQUIRED:
    'This account uses a newer login. Update the extension, then log in again.',
  CREDENTIALS_CHANGED: 'The login of this account just changed. Try again.',
  ALREADY_UPGRADED: 'This account already uses a login key',
  UPGRADE_REQUIRED: 'Upgrade this account to a login key first',
  VAULT_NOT_INITIALIZED: 'Unlock the vault once before changing the login',
  WMK_NOT_REWRAPPED: 'Wrapped master key must be made with the new password',
  VAULT_KEY_CHANGED:
    'The key of this vault changed with the password. Update the extension, then log out and sign in again.',
  VAULT_CHANGED: 'The vault was changed by another request at the same time',
  WMK_EXISTS: 'Wrapped master key already set',
  SERVER_BUSY: 'Server is busy. Please try again in a moment.',
  BODY_TOO_LARGE: 'Request body too large',
  INTERNAL_SERVER_ERROR: 'Internal server error',
  INVALID_SESSION: 'Invalid session',
  SESSION_REVOKED: 'Session has been revoked',
  SESSION_EXPIRED: 'Session has expired',
  SESSION_TOO_OLD: 'Sign in again: this session has reached its maximum length',
  UPDATE_TO_SIGN_UP:
    'Creating an account needs a newer version of the extension. Please update it.',
  UPDATE_TO_SIGN_OUT:
    'Signing out other devices now needs your password. Update the extension.',
  USE_LOGOUT: 'Use POST /auth/logout to end the current session',
  ACCOUNT_DELETED: 'This account was deleted',
  INVALID_TOKEN: 'Invalid or expired token',
  MISSING_AUTH_HEADER: 'Missing or invalid Authorization header'
} as const

/**
 * Sent as `code` along with a 401, for what the device has to do next:
 * - token_invalid: refresh the access token
 * - session_revoked, session_expired: sign in again
 * - session_too_old: in use, but started too long ago. Keep the copy of the vault,
 *   and sign in again
 * - account_deleted: erase everything about the account
 */
export const SESSION_ERROR_CODES = {
  TOKEN_INVALID: 'token_invalid',
  SESSION_REVOKED: 'session_revoked',
  SESSION_EXPIRED: 'session_expired',
  SESSION_TOO_OLD: 'session_too_old',
  ACCOUNT_DELETED: 'account_deleted'
} as const

export const ERROR_NAMES = {
  UNAUTHORIZED: 'UnauthorizedError',
  CONFLICT: 'ConflictError',
  FORBIDDEN: 'ForbiddenError',
  BUSY: 'ServerBusyError'
} as const

/**
 * Create an unauthorized error (invalid credentials)
 */
export function createUnauthorizedError(
  message: string = ERROR_MESSAGES.INVALID_CREDENTIALS
): Error {
  const error = new Error(message)
  error.name = ERROR_NAMES.UNAUTHORIZED
  return error
}

/**
 * Create a conflict error (e.g., login already exists)
 */
export function createConflictError(
  message: string = ERROR_MESSAGES.LOGIN_EXISTS
): Error {
  const error = new Error(message)
  error.name = ERROR_NAMES.CONFLICT
  return error
}

/**
 * Create a forbidden error: the session is valid, but the password or login key
 * sent along with the request is wrong. Not a 401, which means the session ended.
 */
export function createForbiddenError(
  message: string = ERROR_MESSAGES.INVALID_CREDENTIALS
): Error {
  const error = new Error(message)
  error.name = ERROR_NAMES.FORBIDDEN
  return error
}

/**
 * Create a busy error (too many password hashes already waiting)
 */
export function createBusyError(): Error {
  const error = new Error(ERROR_MESSAGES.SERVER_BUSY)
  error.name = ERROR_NAMES.BUSY
  return error
}

/**
 * Log error safely (without sensitive data)
 */
export function logError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Unknown error'
  console.error(`${context}:`, message)
}
