import { describe, expect, it } from 'bun:test'

import {
  assertSafeTestDatabaseUrl,
  isSafeTestDatabaseUrl,
  resolveDatabaseUrl
} from '../src/database/database-url'

describe('test database safety', () => {
  it('treats :memory: as safe', () => {
    expect(isSafeTestDatabaseUrl(':memory:')).toBe(true)
  })

  it('rejects production-style sqlite paths during tests', () => {
    expect(isSafeTestDatabaseUrl('sqlite.db')).toBe(false)
    expect(isSafeTestDatabaseUrl('./sqlite.db')).toBe(false)
    expect(isSafeTestDatabaseUrl('/var/lib/sanctuar/prod.sqlite')).toBe(false)
  })

  it('allows dedicated *.test.db files', () => {
    expect(isSafeTestDatabaseUrl('sanctuar.test.db')).toBe(true)
  })

  it('resolveDatabaseUrl forces :memory: under BUN_TEST', () => {
    const prev = process.env.DATABASE_URL
    process.env.BUN_TEST = '1'
    process.env.DATABASE_URL = 'sqlite.db'
    try {
      expect(resolveDatabaseUrl()).toBe(':memory:')
    } finally {
      process.env.DATABASE_URL = prev
    }
  })

  it('assertSafeTestDatabaseUrl throws for prod path when BUN_TEST=1', () => {
    const prev = process.env.BUN_TEST
    process.env.BUN_TEST = '1'
    try {
      expect(() => assertSafeTestDatabaseUrl('sqlite.db')).toThrow(/Refusing/)
    } finally {
      process.env.BUN_TEST = prev
    }
  })

  it('preload configured DATABASE_URL is in-memory', () => {
    expect(process.env.DATABASE_URL).toBe(':memory:')
    expect(isSafeTestDatabaseUrl(process.env.DATABASE_URL!)).toBe(true)
  })
})
