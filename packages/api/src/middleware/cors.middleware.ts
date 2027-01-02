// CORS middleware - allows browser extensions and local pages
import type { Context, Next } from 'hono'

/**
 * Whether a page or extension with this Origin may call the API: browser
 * extensions, and pages served over HTTP from this machine on any port
 */
export function isOriginAllowed(origin: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }

  switch (url.protocol) {
    case 'chrome-extension:':
    case 'moz-extension:':
      return true
    case 'http:':
      return url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    default:
      return false
  }
}

/** What the extension may read. Browsers hide the others */
const EXPOSED_HEADERS = 'ETag, Content-Type, Retry-After'

export async function cors(c: Context, next: Next) {
  const origin = c.req.header('Origin') || ''
  const isAllowedOrigin = isOriginAllowed(origin)

  // Only allow specific origins - no wildcard fallback for security
  if (!isAllowedOrigin && origin !== '') {
    return c.json({ error: 'Origin not allowed' }, 403)
  }

  const allowOrigin = isAllowedOrigin ? origin : '*'
  const allowMethods = 'GET,POST,PUT,PATCH,DELETE,OPTIONS'
  const requestHeaders = c.req.header('Access-Control-Request-Headers')
  const allowHeaders = requestHeaders || 'Content-Type, Authorization'

  // Pre-set headers so even early returns include CORS
  c.res.headers.set('Access-Control-Allow-Origin', allowOrigin)
  c.res.headers.set('Access-Control-Allow-Methods', allowMethods)
  c.res.headers.set('Access-Control-Allow-Headers', allowHeaders)
  c.res.headers.set('Access-Control-Expose-Headers', EXPOSED_HEADERS)
  c.res.headers.set('Vary', 'Origin')
  if (isAllowedOrigin) {
    // Only advertise credentials when a specific origin is reflected
    c.res.headers.set('Access-Control-Allow-Credentials', 'true')
  }

  // Handle preflight
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: c.res.headers // reuse the headers we just set
    })
  }

  await next()

  // Ensure CORS headers are present on all responses
  c.res.headers.set('Access-Control-Allow-Origin', allowOrigin)
  c.res.headers.set('Access-Control-Allow-Methods', allowMethods)
  c.res.headers.set('Access-Control-Allow-Headers', allowHeaders)
  c.res.headers.set('Access-Control-Expose-Headers', EXPOSED_HEADERS)
  c.res.headers.set('Vary', 'Origin')
  if (isAllowedOrigin) {
    c.res.headers.set('Access-Control-Allow-Credentials', 'true')
  } else {
    c.res.headers.delete('Access-Control-Allow-Credentials')
  }
}
