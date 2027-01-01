// Request body limits - reject oversized bodies before they are parsed
import type { Context, Next } from 'hono'
import { ERROR_MESSAGES } from '../libs/errors'

/**
 * Limit the size of request bodies
 *
 * Bodies without a Content-Length are counted while the route reads them, and
 * cut off at the limit. Hono's own bodyLimit() reads them completely up front,
 * which would hold them in memory even for requests that are about to be
 * refused, such as those without a session.
 * @param maxSize - Largest accepted body, in bytes
 */
export function limitBody(maxSize: number) {
  return async (c: Context, next: Next) => {
    const tooLarge = () => c.json({ error: ERROR_MESSAGES.BODY_TOO_LARGE }, 413)

    const contentLength = c.req.header('content-length')
    if (contentLength && !c.req.header('transfer-encoding')) {
      if (Number(contentLength) > maxSize) return tooLarge()
      return next()
    }

    const body = c.req.raw.body
    if (!body) return next()

    let size = 0
    let exceeded = false
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength
        if (size > maxSize) {
          exceeded = true
          controller.error(new Error(ERROR_MESSAGES.BODY_TOO_LARGE))
        } else {
          controller.enqueue(chunk)
        }
      }
    })
    c.req.raw = new Request(c.req.raw, { body: body.pipeThrough(counter) })

    await next()

    // Reading the body failed, which the route reported as invalid JSON
    if (exceeded) c.res = tooLarge()
  }
}
