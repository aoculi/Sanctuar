/**
 * The real API on a free port, for the journeys of the extension
 * (packages/extension/tests/journeys). Run with Bun by their setup, never by hand:
 *
 * - a new database in memory, whatever the environment says
 * - the real routes, limits and headers: nothing of the API is replaced. Only the
 *   hash of old passwords is cheaper
 * - a second port to control it: moving the clock and reading the database
 *
 * It ends with the process that started it.
 */
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { installClock, moveClock } from './clock'

// Before src/config is imported, which reads them. BUN_TEST makes src/database
// refuse anything but a database in memory
process.env.BUN_TEST = '1'
process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = ':memory:'
process.env.JWT_SECRET = randomBytes(32).toString('hex')
// Each device of a journey has its own address, as behind a reverse proxy
process.env.TRUSTED_PROXIES = '127.0.0.1'

installClock()

const { migrate } = await import('drizzle-orm/bun-sqlite/migrator')
const { config } = await import('../../src/config')
const { db } = await import('../../src/database/db')
const { app } = await import('../../src/app')
const { hashPassword } = await import('../../src/libs/crypto')

config.argon2.auth.memoryCost = 1024
config.argon2.auth.timeCost = 1

migrate(db, { migrationsFolder: join(import.meta.dir, '../../drizzle') })
const sqlite = db.$client

const api = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  maxRequestBodySize: 2 * config.bodyLimit.default,
  fetch: app.fetch
})

const controls: Record<string, (body: any) => unknown> = {
  '/clock': ({ ms }: { ms: number }) => moveClock(ms),

  '/rows': ({ sql, params }: { sql: string; params: string[] }) =>
    sqlite.query(sql).all(...params),

  /** Turn an account into one from before login keys, with the same vault */
  '/make-older': async (body: { login: string; password: string }) => {
    const { changes } = sqlite.run(
      'UPDATE users SET auth_scheme = 1, auth_hash = ? WHERE login = ?',
      [await hashPassword(body.password), body.login]
    )
    if (changes !== 1) throw new Error(`No account "${body.login}"`)
  }
}

const control = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    try {
      const run = controls[new URL(request.url).pathname]
      const result = await run(await request.json())
      return Response.json({ result: result ?? null })
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 })
    }
  }
})

process.stdin.on('end', () => process.exit(0))
process.stdin.resume()

console.log(JSON.stringify({ api: api.port, control: control.port }))
