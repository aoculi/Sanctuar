// Configuration for security parameters and environment variables
export const config = {
  // Server binding
  server: {
    host: process.env.HOST || '127.0.0.1', // Bind only to loopback by default
    port: parseInt(process.env.PORT || '3500', 10),
    // Reverse proxies allowed to set X-Forwarded-For, as comma-separated IPs
    // or CIDR ranges (e.g. "127.0.0.1" or "10.0.0.0/8"). Empty: the header is
    // ignored and the address of the TCP connection is used.
    trustedProxies: process.env.TRUSTED_PROXIES || ''
  },

  // Request body limits in bytes, checked before the JSON is parsed
  bodyLimit: {
    // Largest legitimate body is a manifest: 5 MB of ciphertext, ~6.7 MB as
    // base64. Bigger ones up to this limit still get the manifest's own error.
    default: 8 * 1024 * 1024,
    // Register and login, which are reachable without a session
    auth: 16 * 1024
  },

  // How long a request that holds the whole vault may take to arrive (see
  // middleware/slow-body.middleware.ts). The extension gives a save 30 seconds plus
  // its size at 10 KB/s: more than that here, so that it is the one that gives up
  slowBody: {
    baseSeconds: 60,
    bytesPerSecond: 8_000
  },

  // Database
  database: {
    url: process.env.DATABASE_URL || 'sqlite.db'
  },

  // JWT session configuration
  jwt: {
    secret: (() => {
      const secret = process.env.JWT_SECRET
      if (!secret || secret.trim() === '') {
        console.error(
          'FATAL ERROR: JWT_SECRET environment variable is required'
        )
        console.error('Run: bun run scripts/generate-jwt-secret.ts')
        process.exit(1)
      }
      return secret
    })(),
    // Short-lived access token (JWT exp); client refreshes regularly while active
    expiresIn: '1h',
    // Long-lived server session; PIN unlock after days offline uses POST /auth/refresh
    sessionExpiresIn: '30d',
    // However much a session is used, the password is needed again after this
    sessionMaxAge: '180d',
    // Ended sessions are deleted this long after they expired. Until then, the
    // server can still tell a device that turns up late why it was signed out
    sessionKeptFor: '365d'
  },

  // Rate limiting configuration
  rateLimit: {
    // Sign-ins and sign-ups per address, and checks of the password or login key
    // per session
    auth: {
      maxAttempts: 5, // Maximum attempts per window
      windowMs: 60 * 1000 // 1 minute window
    },
    // Sign-ins per login, from all addresses together: it slows down guessing from
    // many addresses. Well above the limit per address, so that a single one cannot
    // block the owner. Against many, which anyone with IPv6 has, the owner's own
    // addresses are exempt (see knownAddresses)
    login: {
      maxAttempts: 30,
      windowMs: 60 * 1000
    },
    // Per session
    refresh: {
      maxAttempts: 30,
      windowMs: 5 * 60 * 1000
    },
    // Salt lookup before a login. Cheap, and never limited per login: that would
    // let anyone block somebody else's logins.
    prelogin: {
      maxAttempts: 20,
      windowMs: 60 * 1000
    },
    // Saves of the manifest, per session. Far more than someone can make by hand:
    // it only slows down a stolen session that floods the history
    saves: {
      maxAttempts: 120,
      windowMs: 60 * 1000
    }
  },

  // Addresses where an account signed in or was used (see libs/known-addresses.ts)
  knownAddresses: {
    // One list for sign-ins and one for refreshes
    maxPerList: 4,
    keptForMs: 30 * 24 * 60 * 60 * 1000
  },

  // PIN unlock (see routes/pin.routes.ts)
  pin: {
    // Wrong PINs in a row before the server destroys its half. The extension
    // counts to the same number (PIN_FAILED_ATTEMPTS_THRESHOLD).
    maxAttempts: 3,
    // Browsers with a PIN per account; the one unused the longest goes first
    maxPerUser: 20
  },

  // Argon2id parameters for AUTH (password verification)
  argon2: {
    // Changing these is safe: each stored hash carries its own parameters, and
    // is upgraded to the current ones at the next successful login.
    auth: {
      memoryCost: 131072, // 2^17 = 128 MB in KiB
      timeCost: 3,
      parallelism: 1,
      saltLength: 32 // 32 bytes
    },
    // Limits on concurrent server-side hashing (see libs/hash-limiter.ts)
    concurrency: {
      // Total Argon2 memory in use at once. A hash that needs more than this
      // (older 512 MB ones) runs alone.
      memoryBudget: 262144, // 256 MB in KiB
      // Requests allowed to wait for their turn before new ones get a 503
      maxQueued: 16,
      // The same, for hashes that run alone. Each one holds up all others for
      // about a second, and only accounts not upgraded yet have them
      maxQueuedAlone: 2
    },
    // KDF parameters for UEK (User Encryption Key) - client-side derivation
    // IMPORTANT: These values are sent to the client and must be in KiB units
    // because the hash-wasm library expects memorySize in KiB
    kdf: {
      memoryCost: 524288, // 512 MB in KiB (512 * 1024) - NOT bytes!
      timeCost: 3,
      parallelism: 1
    }
  },

  // Validation rules
  validation: {
    password: {
      minLength: 8,
      maxLength: 128
    },
    login: {
      minLength: 3,
      maxLength: 255
    }
  },

  // Manifest constraints (Phase 1)
  manifest: {
    // Maximum manifest size in bytes
    maxSize: 5_000_000 // 5,000,000 bytes (MANIFEST_MAX_SIZE)

    // Vault ID strategy: one vault per user (VAULT_ID_STRATEGY = "user_id")
    // Each user has exactly one vault, vault_id is derived from user_id

    // ETag algorithm: SHA-256 with base64url encoding (ETAG_ALGO = "sha256")
    // Computed as: SHA256(vault_id || version || nonce || ciphertext)

    // Blob encoding: base64 (BLOB_ENCODING = "base64")
    // Client sends nonce and ciphertext as base64-encoded strings
  }
}
