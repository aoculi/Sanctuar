// Authentication middleware - verifies JWT tokens and attaches user info to context
import { Context, Next } from 'hono'
import { ERROR_MESSAGES, logError, SESSION_ERROR_CODES } from '../libs/errors'
import {
  getOldestSessionStart,
  verifyToken,
  verifyTokenForRefresh
} from '../libs/jwt'
import * as sessionRepository from '../repositories/session.repository'
import * as userRepository from '../repositories/user.repository'

/**
 * Extended context with authenticated user information
 */
export interface AuthContext {
  user: {
    userId: string
    jwtId: string
  }
}

/**
 * Check the Bearer token and its session, and attach the user info to the
 * request. Answers 401 otherwise, with a `code` (see SESSION_ERROR_CODES) if the
 * reason tells the device what to do.
 */
function requireSession(verify: typeof verifyToken) {
  return async (c: Context, next: Next) => {
    const authHeader = c.req.header('Authorization')
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return c.json({ error: ERROR_MESSAGES.MISSING_AUTH_HEADER }, 401)
    }

    const token = authHeader.substring(7) // Remove "Bearer " prefix

    try {
      const payload = await verify(token)
      const session = await sessionRepository.findSessionByJwtId(payload.jti)

      if (!session) {
        // No code if the account is merely missing: this may be a restored
        // backup, and the device may hold the last copy of the vault
        return (await userRepository.wasAccountDeleted(payload.sub))
          ? c.json(
              {
                error: ERROR_MESSAGES.ACCOUNT_DELETED,
                code: SESSION_ERROR_CODES.ACCOUNT_DELETED
              },
              401
            )
          : c.json({ error: ERROR_MESSAGES.INVALID_SESSION }, 401)
      }

      if (session.revokedAt !== null) {
        return c.json(
          {
            error: ERROR_MESSAGES.SESSION_REVOKED,
            code: SESSION_ERROR_CODES.SESSION_REVOKED
          },
          401
        )
      }

      if (session.expiresAt < Date.now()) {
        return c.json(
          {
            error: ERROR_MESSAGES.SESSION_EXPIRED,
            code: SESSION_ERROR_CODES.SESSION_EXPIRED
          },
          401
        )
      }

      // After the check above: a device that nobody has used for a month may be
      // lost, and has to erase its copy of the vault however old the session is
      if (session.createdAt < getOldestSessionStart()) {
        return c.json(
          {
            error: ERROR_MESSAGES.SESSION_TOO_OLD,
            code: SESSION_ERROR_CODES.SESSION_TOO_OLD
          },
          401
        )
      }

      // Attach user info to request object for downstream handlers
      ;(c.req.raw as any).jwtId = payload.jti
      ;(c.req.raw as any).userId = payload.sub
    } catch (error) {
      logError('Token verification failed', error)
      return c.json(
        {
          error: ERROR_MESSAGES.INVALID_TOKEN,
          code: SESSION_ERROR_CODES.TOKEN_INVALID
        },
        401
      )
    }

    await next()
  }
}

/** For all routes that need a signed-in user: the access token must be valid */
export const requireAuth = requireSession(verifyToken)

/**
 * Auth for POST /auth/refresh and POST /auth/logout — accepts expired access
 * tokens while the DB session is still valid (long offline + PIN unlock
 * scenario). Any token that can refresh a session must also be able to end it.
 */
export const requireAuthForRefresh = requireSession(verifyTokenForRefresh)
