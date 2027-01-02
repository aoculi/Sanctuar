// The whole API on an empty database in memory, with its real limits
import { afterEach, mock, setSystemTime } from 'bun:test'
import { app } from '../../src/app'
import { clearRateLimits } from '../../src/middleware/rate-limit.middleware'
import { clearDatabase, createTestDatabase } from './setup'

export type RequestOptions = {
  token?: string
  body?: unknown
  headers?: Record<string, string>
  /** Where the request comes from. Without one, all share one unknown address */
  address?: string
  userAgent?: string
}

export type TestApi = ReturnType<typeof createTestApi>

/**
 * Call it once per test file, and reset() before each test. Spies and the clock are
 * put back after each test
 */
export function createTestApi() {
  const { db, sqlite } = createTestDatabase()
  mock.module('../../src/database/db', () => ({ db }))
  afterEach(() => {
    mock.restore()
    setSystemTime()
  })

  async function request(
    method: string,
    path: string,
    { token, body, headers, address, userAgent }: RequestOptions = {}
  ) {
    const response = await app.request(
      path,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token !== undefined && { Authorization: `Bearer ${token}` }),
          ...(userAgent !== undefined && { 'User-Agent': userAgent }),
          ...headers
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      },
      // Like Bun's server, which tells the address of each request
      { requestIP: () => (address ? { address } : null) }
    )
    const text = await response.text()
    return {
      status: response.status,
      body: (text.startsWith('{') ? JSON.parse(text) : text) as any,
      headers: response.headers
    }
  }

  /** Empty the database and the rate limits */
  function reset() {
    clearDatabase(sqlite)
    clearRateLimits()
  }

  return { app, sqlite, request, reset }
}
