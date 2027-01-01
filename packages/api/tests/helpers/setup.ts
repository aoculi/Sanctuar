import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'

import { isSafeTestDatabaseUrl } from '../../src/database/database-url'

export type TestDatabase = {
  db: BunSQLiteDatabase
  sqlite: Database
}

const TEST_DATABASE_URL = ':memory:'

/**
 * Create an isolated in-memory database for a test file.
 * Each file should call installTestDatabase() (or mock db) — never sqlite.db.
 */
export function createTestDatabase(): TestDatabase {
  if (!isSafeTestDatabaseUrl(TEST_DATABASE_URL)) {
    throw new Error(`Invalid test database URL: ${TEST_DATABASE_URL}`)
  }

  const sqlite = new Database(TEST_DATABASE_URL)
  const db = drizzle(sqlite)

  migrate(db, { migrationsFolder: './drizzle' })

  return { db, sqlite }
}

/**
 * Clear all data from test database
 * @param sqlite - SQLite database instance
 */
export function clearDatabase(sqlite: Database) {
  sqlite.run('DELETE FROM bookmark_tags')
  sqlite.run('DELETE FROM bookmarks')
  sqlite.run('DELETE FROM tags')
  sqlite.run('DELETE FROM manifest_history')
  sqlite.run('DELETE FROM manifest_lineage')
  sqlite.run('DELETE FROM manifests')
  sqlite.run('DELETE FROM vaults')
  sqlite.run('DELETE FROM device_pins')
  sqlite.run('DELETE FROM sessions')
  sqlite.run('DELETE FROM users')
  sqlite.run('DELETE FROM deleted_accounts')
}

/**
 * Close test database connection
 * @param sqlite - SQLite database instance
 */
export function closeDatabase(sqlite: Database) {
  sqlite.close()
}
