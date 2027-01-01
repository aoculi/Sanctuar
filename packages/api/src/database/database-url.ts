/**
 * Rules for which SQLite URLs are allowed while `bun test` is running.
 * Prevents accidental reads/writes to production sqlite.db.
 */
export function isSafeTestDatabaseUrl(url: string): boolean {
  const normalized = url.trim().toLowerCase()

  if (normalized === ':memory:') {
    return true
  }

  if (normalized.startsWith('file:')) {
    return (
      normalized.includes('mode=memory') ||
      normalized.includes('cache=shared')
    )
  }

  return /\.test\.(sqlite|db)$/i.test(normalized) || normalized.endsWith('.test.db')
}

export function assertSafeTestDatabaseUrl(url: string): void {
  if (process.env.BUN_TEST !== '1') {
    return
  }

  if (isSafeTestDatabaseUrl(url)) {
    return
  }

  throw new Error(
    `[sanctuar-api tests] Refusing to use production database "${url}". ` +
      'Tests must use DATABASE_URL=:memory: (see tests/preload.ts and .env.test).'
  )
}

export function resolveDatabaseUrl(): string {
  const fromEnv = process.env.DATABASE_URL?.trim()

  if (process.env.BUN_TEST === '1') {
    const testUrl = fromEnv && isSafeTestDatabaseUrl(fromEnv) ? fromEnv : ':memory:'
    return testUrl
  }

  return fromEnv || 'sqlite.db'
}
