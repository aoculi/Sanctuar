import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'

import { assertSafeTestDatabaseUrl, resolveDatabaseUrl } from './database-url'

const databaseUrl = resolveDatabaseUrl()
assertSafeTestDatabaseUrl(databaseUrl)

const sqlite = new Database(databaseUrl)
export const db = drizzle(sqlite)
