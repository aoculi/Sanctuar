/**
 * Runs before every test file (see bunfig.toml).
 * Forces an isolated in-memory DB and test secrets — never the prod .env sqlite.db.
 */
import {
  assertSafeTestDatabaseUrl,
  isSafeTestDatabaseUrl
} from '../src/database/database-url'

process.env.BUN_TEST ??= '1'
process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = ':memory:'
process.env.JWT_SECRET =
  'test-secret-for-jwt-signing-do-not-use-in-production-0123456789abcdef'
process.env.PORT ??= '3200'

// Imported only now: src/config reads the environment when it loads and exits
// without a JWT_SECRET, and a static import would run before the lines above.
const { config } = await import('../src/config')

config.database.url = process.env.DATABASE_URL

assertSafeTestDatabaseUrl(process.env.DATABASE_URL)

if (!isSafeTestDatabaseUrl(process.env.DATABASE_URL)) {
  throw new Error(
    `Test preload failed: DATABASE_URL is not safe (${process.env.DATABASE_URL})`
  )
}

// Faster Argon2 for the test suite (see tests/helpers/setup.ts)
config.argon2.auth.memoryCost = 65536
config.argon2.auth.timeCost = 2
config.argon2.kdf.memoryCost = 131072

// The API logs each sign-in and save. Errors are still printed: a test that
// expects one catches it (see tests/helpers/console.ts)
console.log = () => {}
