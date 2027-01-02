import { describe, expect, it } from 'bun:test'
import path from 'path'

/** Load the preload in a fresh process, as `bun test` does before any test */
function loadPreload(env: Record<string, string>) {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      '-e',
      `await import('./tests/preload.ts')
       const { config } = await import('./src/config')
       process.stdout.write(JSON.stringify({
         secret: config.jwt.secret,
         database: config.database.url
       }))`
    ],
    cwd: path.resolve(import.meta.dir, '..'),
    // Variables set here win over any local .env file, even when empty
    env: { PATH: process.env.PATH ?? '', ...env }
  })
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString()
  }
}

describe('test preload', () => {
  it('works without a JWT_SECRET (clean checkout, no .env)', () => {
    const result = loadPreload({ JWT_SECRET: '', DATABASE_URL: '' })

    expect(result.stderr).not.toContain('FATAL ERROR')
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout).secret).toStartWith('test-secret')
  })

  it('never uses the secret or database of a local .env', () => {
    const result = loadPreload({
      JWT_SECRET: 'secret-from-a-local-env-file-0123456789abcdef',
      DATABASE_URL: 'sqlite.db'
    })

    expect(result.exitCode).toBe(0)
    const { secret, database } = JSON.parse(result.stdout)
    expect(secret).toStartWith('test-secret')
    expect(database).toBe(':memory:')
  })
})
