// Time to send a whole vault - Bun closes a connection that is too slow for that
import type { Context, Next } from 'hono'
import { config } from '../config'

/** The limit that Bun has for all connections, in seconds */
const USUAL_TIMEOUT = 10

/** Seconds to wait for a body of this size */
export function getBodyTime(contentLength: number): number {
  const { baseSeconds, bytesPerSecond } = config.slowBody
  const size = Math.min(contentLength, config.bodyLimit.default)
  return Math.ceil(baseSeconds + size / bytesPerSecond)
}

/**
 * Let a slow line finish sending a large body
 *
 * Bun closes a connection after 10 seconds without traffic, and what arrives at
 * less than about 16 KB/s does not count as traffic. A longer idleTimeout only
 * moves that, and would apply to everyone. This gives the request a deadline that
 * depends on its size instead.
 *
 * Use it after requireAuth: others must not be able to keep connections open.
 */
export async function allowSlowBody(c: Context, next: Next) {
  // Bun passes its server as the env; there is none in tests without a server.
  // Without a Content-Length, as browsers always send, the normal limit applies.
  const server = c.env as Partial<Bun.Server<unknown>> | undefined
  const contentLength = Number(c.req.header('content-length'))
  if (!server?.timeout || !(contentLength > 0)) return next()

  // The one Bun knows. It only accepts that
  const request = c.req.raw
  server.timeout(request, 0)
  const deadline = setTimeout(
    () => server.timeout?.(request, 1),
    getBodyTime(contentLength) * 1000
  )
  try {
    await next()
  } finally {
    clearTimeout(deadline)
    // It stays with the connection, which is used again for other requests
    server.timeout(request, USUAL_TIMEOUT)
  }
}
