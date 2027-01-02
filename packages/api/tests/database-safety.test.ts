import { describe, expect, it } from 'bun:test'

import {
  assertSafeTestDatabaseUrl,
  isSafeTestDatabaseUrl,
  resolveDatabaseUrl
} from '../src/database/database-url'

describe('test database safety', () => {
  it('accepts a database in memory', () => {
    expect(isSafeTestDatabaseUrl(':memory:')).toBe(true)
  })

  it('rejects the path of a real database', () => {
    expect(isSafeTestDatabaseUrl('sqlite.db')).toBe(false)
    expect(isSafeTestDatabaseUrl('./sqlite.db')).toBe(false)
    expect(isSafeTestDatabaseUrl('/var/lib/sanctuar/prod.sqlite')).toBe(false)
  })

  it('allows dedicated *.test.db files', () => {
    expect(isSafeTestDatabaseUrl('sanctuar.test.db')).toBe(true)
  })

  it('uses a database in memory, whatever DATABASE_URL says', () => {
    const prev = process.env.DATABASE_URL
    process.env.BUN_TEST = '1'
    process.env.DATABASE_URL = 'sqlite.db'
    try {
      expect(resolveDatabaseUrl()).toBe(':memory:')
    } finally {
      process.env.DATABASE_URL = prev
    }
  })

  it('refuses to run on a real database file', () => {
    const prev = process.env.BUN_TEST
    process.env.BUN_TEST = '1'
    try {
      expect(() => assertSafeTestDatabaseUrl('sqlite.db')).toThrow(/Refusing/)
    } finally {
      process.env.BUN_TEST = prev
    }
  })

  it('runs these tests themselves in memory', () => {
    expect(process.env.DATABASE_URL).toBe(':memory:')
    expect(isSafeTestDatabaseUrl(process.env.DATABASE_URL!)).toBe(true)
  })
})
