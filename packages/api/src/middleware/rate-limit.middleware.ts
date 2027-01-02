// Rate limiting middleware - protects auth endpoints from brute force attacks
import type { Context, Next } from 'hono'
import { every } from 'hono/combine'
import { config } from '../config'
import { getClientKey } from '../libs/client-ip'
import { requireAuth } from './auth.middleware'
import { limitBody } from './body-limit.middleware'

/**
 * Rate limit entry tracking attempts and reset time
 */
interface RateLimitEntry {
  attempts: number
  resetAt: number // Timestamp when the counter resets
}

/**
 * In-memory storage for rate limiting
 * - ipLimits: Track attempts per IP address
 * - loginLimits: Track attempts per login identifier
 * - refreshLimits: Track refresh attempts per user ID
 * - preloginLimits: Track salt lookups per IP address
 * - credentialLimits: Track login upgrades, password changes and account
 *   deletions per session
 * - saveLimits: Track saves of the manifest per session
 */
const rateLimitStore = {
  ipLimits: new Map<string, RateLimitEntry>(),
  loginLimits: new Map<string, RateLimitEntry>(),
  refreshLimits: new Map<string, RateLimitEntry>(),
  preloginLimits: new Map<string, RateLimitEntry>(),
  credentialLimits: new Map<string, RateLimitEntry>(),
  saveLimits: new Map<string, RateLimitEntry>()
}

/**
 * Cleanup old entries from the rate limit store
 * Removes entries that have expired (past their reset time)
 */
function cleanupExpiredEntries() {
  const now = Date.now()

  for (const limits of Object.values(rateLimitStore)) {
    for (const [key, entry] of limits.entries()) {
      if (now >= entry.resetAt) limits.delete(key)
    }
  }
}

/**
 * Check and update rate limit for a given key
 * @param store - Map to check/update
 * @param key - Identifier (IP, login or user ID)
 * @param limits - Attempts allowed per window
 * @returns Object with isLimited flag and secondsUntilReset
 */
function checkRateLimit(
  store: Map<string, RateLimitEntry>,
  key: string,
  limits: { maxAttempts: number; windowMs: number } = config.rateLimit.auth
): { isLimited: boolean; secondsUntilReset: number } {
  const now = Date.now()
  const { maxAttempts, windowMs } = limits

  const entry = store.get(key)

  // No entry or expired - create new entry
  if (!entry || now >= entry.resetAt) {
    store.set(key, {
      attempts: 1,
      resetAt: now + windowMs
    })
    return { isLimited: false, secondsUntilReset: 0 }
  }

  // Entry exists and is still valid
  entry.attempts += 1

  // Check if limit exceeded
  if (entry.attempts > maxAttempts) {
    const secondsUntilReset = Math.ceil((entry.resetAt - now) / 1000)
    return { isLimited: true, secondsUntilReset }
  }

  return { isLimited: false, secondsUntilReset: 0 }
}

/**
 * Limit authentication requests per client IP
 */
async function rateLimitByIp(c: Context, next: Next) {
  // Cleanup expired entries periodically (on each request)
  cleanupExpiredEntries()

  // Check IP-based rate limit
  const ipLimit = checkRateLimit(rateLimitStore.ipLimits, getClientKey(c))
  if (ipLimit.isLimited) {
    return c.json(
      {
        error: 'Too many requests. Please try again later.'
      },
      429,
      {
        'Retry-After': ipLimit.secondsUntilReset.toString(),
        'X-RateLimit-Limit': config.rateLimit.auth.maxAttempts.toString(),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': ipLimit.secondsUntilReset.toString()
      }
    )
  }

  await next()
}

/**
 * Limit authentication requests per login (if one is provided in the body)
 */
async function rateLimitByLogin(c: Context, next: Next) {
  // We need to clone the request to peek at the body without consuming it
  try {
    // Clone the request so we can read the body
    const clonedReq = c.req.raw.clone()
    const body = await clonedReq.json()

    // Logins that are too long are left to the validator, which rejects them,
    // rather than kept in memory as keys
    const rawLogin = (body as { login?: unknown } | null)?.login
    if (
      typeof rawLogin === 'string' &&
      rawLogin.length <= config.validation.login.maxLength
    ) {
      const login = rawLogin.toLowerCase().trim()
      const loginLimit = checkRateLimit(rateLimitStore.loginLimits, login)

      if (loginLimit.isLimited) {
        return c.json(
          {
            error: 'Too many requests for this account. Please try again later.'
          },
          429,
          {
            'Retry-After': loginLimit.secondsUntilReset.toString(),
            'X-RateLimit-Limit': config.rateLimit.auth.maxAttempts.toString(),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': loginLimit.secondsUntilReset.toString()
          }
        )
      }
    }
  } catch (error) {
    // If body parsing fails, just continue with IP-based limiting
    // The actual request handler will handle the invalid JSON
  }

  await next()
}

/**
 * Protection for the authentication endpoints, in this order: limit per IP,
 * body size limit (so that nothing oversized is parsed), limit per login
 * Returns 429 Too Many Requests with Retry-After header when limits exceeded
 *
 * Configuration:
 * - 5 attempts per minute per IP (per /64 for IPv6)
 * - 5 attempts per minute per login key
 */
export const rateLimitAuth = every(
  rateLimitByIp,
  limitBody(config.bodyLimit.auth),
  rateLimitByLogin
)

/**
 * Protection for the salt lookup before a login: limit per IP, then body size
 */
export const rateLimitPrelogin = every(async (c: Context, next: Next) => {
  cleanupExpiredEntries()
  const limits = config.rateLimit.prelogin
  const limit = checkRateLimit(
    rateLimitStore.preloginLimits,
    getClientKey(c),
    limits
  )
  if (limit.isLimited) return tooManyRequests(c, limits.maxAttempts, limit)
  await next()
}, limitBody(config.bodyLimit.auth))

/**
 * Protection for the endpoints that check a password or login key within a
 * session, in this order: body size, session, limit per session, so that a stolen
 * one cannot be used to guess them. Not per user: whoever stole it could then keep
 * the owner from changing the password, which is what ends that session. New
 * sessions need the password, so nobody gets more attempts that way. The body limit
 * must come first: it replaces the raw request, which requireAuth stores the user ID
 * on.
 */
const protectCredentials = (maxBodySize: number) =>
  every(limitBody(maxBodySize), requireAuth, async (c: Context, next: Next) => {
    cleanupExpiredEntries()
    const jwtId = (c.req.raw as any).jwtId as string
    const limit = checkRateLimit(rateLimitStore.credentialLimits, jwtId)
    if (limit.isLimited) {
      return tooManyRequests(c, config.rateLimit.auth.maxAttempts, limit)
    }
    await next()
  })

export const requireAuthForCredentials = protectCredentials(
  config.bodyLimit.auth
)

/** The same, for a request that also holds the whole vault */
export const requireAuthForRekey = protectCredentials(config.bodyLimit.default)

/**
 * Limit saves of the manifest. Per session, so that a stolen one cannot keep the
 * owner from repairing the vault. Use it after requireAuth
 */
export async function rateLimitSaves(c: Context, next: Next) {
  cleanupExpiredEntries()
  const limits = config.rateLimit.saves
  const jwtId = (c.req.raw as any).jwtId as string
  const limit = checkRateLimit(rateLimitStore.saveLimits, jwtId, limits)
  if (limit.isLimited) return tooManyRequests(c, limits.maxAttempts, limit)
  await next()
}

function tooManyRequests(
  c: Context,
  maxAttempts: number,
  { secondsUntilReset }: { secondsUntilReset: number }
) {
  return c.json({ error: 'Too many requests. Please try again later.' }, 429, {
    'Retry-After': secondsUntilReset.toString(),
    'X-RateLimit-Limit': maxAttempts.toString(),
    'X-RateLimit-Remaining': '0',
    'X-RateLimit-Reset': secondsUntilReset.toString()
  })
}

/**
 * Clear all rate limit data (useful for testing)
 */
export function clearRateLimits() {
  for (const limits of Object.values(rateLimitStore)) limits.clear()
}

/**
 * Get current rate limit stats (useful for testing/debugging)
 */
export function getRateLimitStats() {
  return {
    ipLimits: rateLimitStore.ipLimits.size,
    loginLimits: rateLimitStore.loginLimits.size,
    refreshLimits: rateLimitStore.refreshLimits.size
  }
}

/**
 * Rate limiting middleware for token refresh endpoint
 * More lenient than auth endpoints since refresh is called frequently
 * Tracks requests by user ID (from JWT)
 * Returns 429 Too Many Requests with Retry-After header when limits exceeded
 *
 * Configuration:
 * - 30 attempts per 5 minutes per user
 *
 * @returns Hono middleware function
 */
export async function rateLimitRefresh(c: Context, next: Next) {
  // Cleanup expired entries periodically
  cleanupExpiredEntries()

  // Get user ID from authenticated context (set by requireAuth middleware)
  const userId = (c.req.raw as any).userId as string
  if (!userId) {
    // If no userId, something went wrong with auth - let requireAuth handle it
    await next()
    return
  }

  // Use a separate store for refresh rate limiting
  // More lenient: 30 attempts per 5 minutes
  const maxAttempts = 30
  const windowMs = 5 * 60 * 1000 // 5 minutes

  const entry = rateLimitStore.refreshLimits.get(userId)
  const now = Date.now()

  // No entry or expired - create new entry
  if (!entry || now >= entry.resetAt) {
    rateLimitStore.refreshLimits.set(userId, {
      attempts: 1,
      resetAt: now + windowMs
    })
    await next()
    return
  }

  // Entry exists and is still valid
  entry.attempts += 1

  // Check if limit exceeded
  if (entry.attempts > maxAttempts) {
    const secondsUntilReset = Math.ceil((entry.resetAt - now) / 1000)
    return c.json(
      {
        error: 'Too many refresh requests. Please try again later.'
      },
      429,
      {
        'Retry-After': secondsUntilReset.toString(),
        'X-RateLimit-Limit': maxAttempts.toString(),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': secondsUntilReset.toString()
      }
    )
  }

  await next()
}
