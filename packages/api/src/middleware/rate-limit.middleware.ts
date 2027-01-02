// Rate limiting middleware - protects auth endpoints from brute force attacks
import type { Context, Next } from 'hono'
import { every } from 'hono/combine'
import { config } from '../config'
import { getClientKey } from '../libs/client-ip'
import {
  forgetAllAddresses,
  forgetOutdatedAddresses,
  isKnownAddress
} from '../libs/known-addresses'
import { findUserByLogin } from '../repositories/user.repository'
import { requireAuth } from './auth.middleware'
import { limitBody } from './body-limit.middleware'
import { allowSlowBody } from './slow-body.middleware'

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
 * - refreshLimits: Track refresh attempts per session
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

const CLEANUP_INTERVAL_MS = 10 * 1000
let lastCleanup = 0

/**
 * Cleanup old entries from the rate limit store
 * Removes entries that have expired (past their reset time). Not at each request, as
 * it goes through all of them: many addresses at once would make that slow
 */
function cleanupExpiredEntries() {
  const now = Date.now()
  // Also if the clock was set back
  if (Math.abs(now - lastCleanup) < CLEANUP_INTERVAL_MS) return
  lastCleanup = now
  forgetOutdatedAddresses()

  for (const limits of Object.values(rateLimitStore)) {
    for (const [key, entry] of limits.entries()) {
      if (now >= entry.resetAt) limits.delete(key)
    }
  }
}

/**
 * Check and update rate limit for a given key
 * @param store - Map to check/update
 * @param key - Identifier (IP, login or session)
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
    return tooManyRequests(c, config.rateLimit.auth.maxAttempts, ipLimit)
  }

  await next()
}

/** The login in the body, without consuming it. null if there is no valid one */
async function peekLogin(c: Context): Promise<string | null> {
  try {
    // Clone the request so we can read the body
    const body = await c.req.raw.clone().json()
    const login = (body as { login?: unknown } | null)?.login
    // Logins that are too long are left to the validator, which rejects them,
    // rather than kept in memory as keys
    return typeof login === 'string' &&
      login.length <= config.validation.login.maxLength
      ? login
      : null
  } catch {
    // The actual request handler will handle the invalid JSON
    return null
  }
}

/**
 * Limit sign-ins per login, except from an address that the owner uses: anyone can
 * send wrong passwords for a login, and would otherwise lock its owner out.
 */
async function rateLimitByLogin(c: Context, next: Next) {
  const login = (await peekLogin(c))?.trim()
  if (login !== undefined) {
    const limits = config.rateLimit.login
    const key = login.toLowerCase()
    const limit = checkRateLimit(rateLimitStore.loginLimits, key, limits)

    if (limit.isLimited) {
      const user = await findUserByLogin(login)
      if (!user || !isKnownAddress(user.userId, getClientKey(c))) {
        return tooManyRequests(
          c,
          limits.maxAttempts,
          limit,
          'Too many requests for this account. Please try again later.'
        )
      }
    }
  }

  await next()
}

/**
 * Protection for the sign-up, in this order: limit per IP (per /64 for IPv6), body
 * size limit (so that nothing oversized is parsed). Not per login: a sign-up guesses
 * no password, and must not use up the sign-ins of an account that exists.
 */
export const rateLimitRegister = every(
  rateLimitByIp,
  limitBody(config.bodyLimit.auth)
)

/** Protection for the sign-in: the same, then the limit per login */
export const rateLimitLogin = every(rateLimitRegister, rateLimitByLogin)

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
export const requireAuthForRekey = every(
  protectCredentials(config.bodyLimit.default),
  allowSlowBody
)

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
  { secondsUntilReset }: { secondsUntilReset: number },
  error = 'Too many requests. Please try again later.'
) {
  return c.json({ error }, 429, {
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
  forgetAllAddresses()
  lastCleanup = 0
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
 * Limit token refreshes. Per session, so that a stolen one cannot use up those of the
 * owner's other devices. Use it after requireAuthForRefresh
 */
export async function rateLimitRefresh(c: Context, next: Next) {
  cleanupExpiredEntries()
  const limits = config.rateLimit.refresh
  const jwtId = (c.req.raw as any).jwtId as string
  const limit = checkRateLimit(rateLimitStore.refreshLimits, jwtId, limits)
  if (limit.isLimited) {
    return tooManyRequests(
      c,
      limits.maxAttempts,
      limit,
      'Too many refresh requests. Please try again later.'
    )
  }
  await next()
}
