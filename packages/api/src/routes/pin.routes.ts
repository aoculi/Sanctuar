// PIN routes - the server's half of a PIN unlock
//
// A PIN has few digits, so anyone who copies a browser profile could try them
// all. That is why the device cannot open its vault key with the PIN alone: it
// also needs a random share kept here, which takes a key derived from the PIN
// to get, and is deleted after a few wrong ones.
//
// The server learns neither the PIN nor the vault key. The PIN key is derived
// with a salt that never leaves the device, so the server cannot try PINs.
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { ERROR_MESSAGES, logError } from '../libs/errors'
import { base64Bytes, createValidationErrorHandler } from '../libs/validation'
import { config } from '../config'
import { requireAuth } from '../middleware/auth.middleware'
import { limitBody } from '../middleware/body-limit.middleware'
import {
  deleteDevicePin,
  openDevicePin,
  setDevicePin
} from '../repositories/device-pin.repository'

const pin = new Hono()

// In this order: the body limit replaces the request that the user is attached to
pin.use('*', limitBody(config.bodyLimit.auth), requireAuth)
pin.onError((error, c) => {
  // A request that is not valid, such as a body that is not JSON
  if (error instanceof HTTPException) return error.getResponse()
  logError('PIN error', error)
  return c.json({ error: ERROR_MESSAGES.INTERNAL_SERVER_ERROR }, 500)
})

const idParam = zValidator(
  'param',
  z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) }),
  createValidationErrorHandler()
)
const userIdOf = (c: { req: { raw: Request } }) =>
  (c.req.raw as any).userId as string

/**
 * PUT /pin/:id
 *
 * Store the share of a device, or replace it. Resets the attempt counter,
 * which is safe because the earlier share is gone.
 *
 * Request body:
 *   - proof: base64, 32 bytes, key derived from the PIN
 *   - share: base64, 32 random bytes
 *
 * Response 200: { "ok": true }
 * Errors: 400, 401, 413, 500
 */
pin.put(
  '/:id',
  idParam,
  zValidator(
    'json',
    z.object({ proof: base64Bytes(32), share: base64Bytes(32) }),
    createValidationErrorHandler()
  ),
  (c) => {
    const { proof, share } = c.req.valid('json')
    setDevicePin({
      userId: userIdOf(c),
      pinId: c.req.valid('param').id,
      proof,
      share: Buffer.from(share, 'base64')
    })
    return c.json({ ok: true }, 200)
  }
)

/**
 * POST /pin/:id/unlock
 *
 * Get the share back for a correct PIN. The third wrong one in a row deletes it.
 *
 * Request body:
 *   - proof: base64, 32 bytes
 *
 * Response 200: { "share": "<base64>" }
 * Errors:
 *   - 400, 401, 413, 500
 *   - 403: Wrong PIN, { "error": "...", "details": { "attempts_left": 2 } }
 *   - 404: No share: never set, or deleted
 */
pin.post(
  '/:id/unlock',
  idParam,
  zValidator(
    'json',
    z.object({ proof: base64Bytes(32) }),
    createValidationErrorHandler()
  ),
  (c) => {
    const result = openDevicePin(
      userIdOf(c),
      c.req.valid('param').id,
      c.req.valid('json').proof
    )
    // The extension compares this text, to tell it from any other 404
    if (!result) return c.json({ error: 'PIN not set' }, 404)
    if (!result.ok) {
      return c.json(
        {
          error: 'Invalid PIN',
          details: { attempts_left: result.attemptsLeft }
        },
        403
      )
    }
    return c.json({ share: result.share.toString('base64') }, 200)
  }
)

/**
 * DELETE /pin/:id
 *
 * Response 200: { "ok": true }, also if there was none
 */
pin.delete('/:id', idParam, (c) => {
  deleteDevicePin(userIdOf(c), c.req.valid('param').id)
  return c.json({ ok: true }, 200)
})

export default pin
