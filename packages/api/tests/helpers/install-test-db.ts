import { mock } from 'bun:test'

import { createTestDatabase, type TestDatabase } from './setup'

const DB_MODULE = '../../../src/database/db'

/**
 * In-memory SQLite + drizzle instance for a single test file.
 * Mocks `src/database/db` so route handlers never touch prod sqlite.db.
 */
export function installTestDatabase(): TestDatabase {
  const testDb = createTestDatabase()
  mock.module(DB_MODULE, () => ({ db: testDb.db }))
  return testDb
}
