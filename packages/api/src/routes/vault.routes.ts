// Vault routes - handles /vault endpoints
import { zValidator } from '@hono/zod-validator'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { createValidationErrorHandler } from '../libs/validation'
import { requireAuth } from '../middleware/auth.middleware'
import { rateLimitSaves } from '../middleware/rate-limit.middleware'
import { allowSlowBody } from '../middleware/slow-body.middleware'
import {
  getHistory,
  getHistoryVersion,
  getManifest,
  getVaultKeys,
  getVaultMetadata,
  getVersionEtag,
  upsertManifest
} from '../services/vault.service'

const vault = new Hono()

export type AppType = typeof vault

// Validation schema for PUT /vault/manifest
const manifestSchema = z.object({
  version: z.number().int().positive('Version must be a positive integer'),
  nonce: z.string().min(1, 'Nonce is required'),
  ciphertext: z.string().min(1, 'Ciphertext is required'),
  size: z.number().int().nonnegative().optional(),
  key_id: z.string().max(64).optional()
})

/**
 * GET /vault
 *
 * Return non-secret metadata about the caller's vault
 * - Resolves user_id from Bearer token
 * - Lazily creates vault if it doesn't exist
 * - Returns vault metadata (version, size, manifest status)
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200:
 *   {
 *     "vault_id": "vlt_abc123",
 *     "version": 0,
 *     "bytes_total": 0,
 *     "has_manifest": false,
 *     "updated_at": 1730000000000
 *   }
 *
 * Errors:
 *   - 401: Missing, invalid, or expired token
 *   - 500: Server error
 */
vault.get('/', requireAuth, async (c) => {
  try {
    // Get user ID from authenticated context (attached by middleware)
    const userId = (c.req.raw as any).userId as string

    // Get vault metadata (will create vault if needed)
    const metadata = await getVaultMetadata(userId)

    // Return vault metadata
    return c.json(metadata, 200)
  } catch (error) {
    // Log unexpected errors (no sensitive data)
    if (error instanceof Error) {
      console.error('Get vault error:', error.message)
    }

    // Generic server error response
    return c.json(
      {
        error: 'Internal server error'
      },
      500
    )
  }
})

/**
 * GET|HEAD /vault/manifest
 *
 * Fetch the encrypted manifest blob for the caller's vault (GET)
 * OR check current ETag and version without downloading blob (HEAD)
 * - Resolves user_id from Bearer token
 * - Derives vault_id from user_id
 * - For HEAD: Returns headers only (no body)
 * - For GET: Returns full encrypted manifest data
 *
 * Auth: Authorization: Bearer <token>
 *
 * Response 200 (GET):
 *   {
 *     "vault_id": "vlt_abc123",
 *     "version": 12,
 *     "etag": "L5z7w8...base64url",
 *     "nonce": "<base64>",
 *     "ciphertext": "<base64>",
 *     "size": 123456,
 *     "updated_at": 1730000000000
 *   }
 *
 * Response 200 (HEAD, headers only):
 *   etag: "L5z7w8...base64url"
 *   x-vault-version: "12"
 *
 * Errors:
 *   - 401: Missing, invalid, or expired token
 *   - 404: Manifest not found (not initialized yet)
 *   - 500: Server error
 */
vault.on(['GET', 'HEAD'], '/manifest', requireAuth, async (c) => {
  try {
    // Get user ID from authenticated context (attached by middleware)
    const userId = (c.req.raw as any).userId as string

    // Get manifest data
    const manifest = await getManifest(userId)

    // Handle HEAD request - return headers only
    if (c.req.method === 'HEAD') {
      c.header('etag', manifest.etag)
      c.header('x-vault-version', manifest.version.toString())
      return c.body(null)
    }

    // Handle GET request - return full manifest
    return c.json(manifest, 200)
  } catch (error) {
    // Handle known errors
    if (error instanceof Error) {
      if (error.name === 'NotFoundError') {
        return c.json(
          {
            error: 'Manifest not found'
          },
          404
        )
      }

      // Log unexpected errors (no sensitive data)
      console.error('Get/Head manifest error:', error.message)
    }

    // Generic server error response
    return c.json(
      {
        error: 'Internal server error'
      },
      500
    )
  }
})

/**
 * PUT /vault/manifest
 *
 * Create or update encrypted manifest with optimistic concurrency control
 * - Resolves user_id from Bearer token
 * - Validates version sequencing (must be current + 1)
 * - Requires If-Match header for updates (version > 1)
 * - Computes ETag from vault_id || version || nonce || ciphertext
 *
 * Auth: Authorization: Bearer <token>
 * Headers:
 *   - If-Match: <etag> (required for version > 1)
 *
 * Request body:
 *   {
 *     "version": 13,
 *     "nonce": "<base64>",
 *     "ciphertext": "<base64>",
 *     "size": 123456 (optional)
 *   }
 *
 * Response 201 Created (first manifest):
 *   {
 *     "vault_id": "vlt_abc123",
 *     "version": 1,
 *     "etag": "Kf2...base64url",
 *     "updated_at": 1730000000000
 *   }
 *
 * Response 200 OK (updates):
 *   {
 *     "vault_id": "vlt_abc123",
 *     "version": 13,
 *     "etag": "JH8...base64url",
 *     "updated_at": 1730000000000
 *   }
 *
 * Errors:
 *   - 400: Invalid body (missing fields, non-base64), or an encrypted manifest
 *     that was saved before
 *   - 401: Unauthorized
 *   - 409: Conflict (ETag mismatch or version sequencing)
 *   - 413: Payload too large (exceeds 5MB)
 *   - 429: Too many saves
 *   - 500: Server error
 */
vault.put(
  '/manifest',
  requireAuth,
  rateLimitSaves,
  allowSlowBody,
  zValidator('json', manifestSchema, createValidationErrorHandler()),
  async (c) => {
    try {
      // Get user ID from authenticated context
      const userId = (c.req.raw as any).userId as string

      // Get validated request body
      const body = c.req.valid('json')

      // Get If-Match header
      const ifMatch = c.req.header('If-Match')

      // Upsert manifest
      const { output, isNew } = await upsertManifest(userId, body, ifMatch)

      // Return 201 for first manifest, 200 for updates
      return c.json(output, isNew ? 201 : 200)
    } catch (error) {
      // Handle known errors
      if (error instanceof Error) {
        if (error.name === 'ValidationError') {
          return c.json(
            {
              error: error.message
            },
            400
          )
        }

        if (error.name === 'ForbiddenError') {
          return c.json({ error: error.message }, 403)
        }

        if (error.name === 'ConflictError') {
          return c.json(
            {
              error: error.message
            },
            409
          )
        }

        if (error.name === 'PayloadTooLargeError') {
          return c.json(
            {
              error: error.message
            },
            413
          )
        }

        // Log unexpected errors (no sensitive data)
        console.error('Put manifest error:', error.message)
      }

      // Generic server error response
      return c.json(
        {
          error: 'Internal server error'
        },
        500
      )
    }
  }
)

// Nothing here deletes or changes the history: a session alone must not be able to,
// as it may be stolen. Restoring a version is a normal save by the client, the only
// one who can read it.

/** Version number in the path */
const VERSION = ':version{[0-9]{1,15}}'

/** Answer with what `load` returns. Errors are logged without sensitive data */
async function respond(
  c: Context,
  load: (userId: string) => Promise<{ body: object; status: 200 | 404 }>
) {
  try {
    const { body, status } = await load((c.req.raw as any).userId as string)
    return c.json(body, status)
  } catch (error) {
    console.error(
      'Vault history error:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    return c.json({ error: 'Internal server error' }, 500)
  }
}

/**
 * GET /vault/keys
 *
 * The name of the current vault key, and the earlier ones, encrypted with it. Both
 * null until the key has changed with the password (POST /auth/rekey)
 *
 * Response 200:
 *   { "key_id": "<base64, 16 bytes>", "old_keys": "<base64>" }
 */
vault.get('/keys', requireAuth, (c) =>
  respond(c, async (userId) => ({
    body: await getVaultKeys(userId),
    status: 200
  }))
)

/**
 * GET /vault/history
 *
 * List the earlier versions of the manifest that are kept (see
 * libs/history-retention.ts), newest first. The current one is not included.
 *
 * Response 200:
 *   {
 *     "versions": [
 *       {
 *         "version": 12,
 *         "etag": "L5z7w8...base64url",
 *         "size": 123456,
 *         "created_at": 1730000000000,
 *         "replaced_at": 1730000500000
 *       }
 *     ]
 *   }
 */
vault.get('/history', requireAuth, (c) =>
  respond(c, async (userId) => ({
    body: { versions: await getHistory(userId) },
    status: 200
  }))
)

/**
 * GET /vault/history/:version
 *
 * Fetch an earlier version, in the format of GET /vault/manifest
 *
 * Errors:
 *   - 404: Not in the history, or no longer
 */
vault.get(`/history/${VERSION}`, requireAuth, (c) =>
  respond(c, async (userId) => {
    const manifest = await getHistoryVersion(
      userId,
      Number(c.req.param('version'))
    )
    return manifest
      ? { body: manifest, status: 200 }
      : { body: { error: 'Version not found' }, status: 404 }
  })
)

/**
 * GET /vault/lineage/:version
 *
 * Tell which ETag a version has or had on this server, also once its content is no
 * longer kept. A device whose version had another ETag here knows that the server
 * was restored from a backup, and that it may have bookmarks the server lost.
 *
 * Response 200:
 *   { "version": 12, "etag": "L5z7w8...base64url" }
 *   { "version": 12, "etag": null }   no record: never reached, or replaced before
 *                                     the server kept records
 */
vault.get(`/lineage/${VERSION}`, requireAuth, (c) =>
  respond(c, async (userId) => {
    const version = Number(c.req.param('version'))
    return {
      body: { version, etag: await getVersionEtag(userId, version) },
      status: 200
    }
  })
)

export default vault
