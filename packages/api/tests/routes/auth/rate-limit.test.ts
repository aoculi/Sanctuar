import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'
import {
  clearRateLimits,
  getRateLimitStats
} from '../../../src/middleware/rate-limit.middleware'
import { newAccount } from '../../helpers/login-key-client'
import { addPasswordAccount } from '../../helpers/auth'
import { testUsers } from '../../helpers/fixtures'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

// Create test database
const { db, sqlite } = createTestDatabase()

// Mock db module
mock.module('../../../src/database/db', () => ({ db }))

// Import routes after mocking
const authRoutes = (await import('../../../src/routes/auth.routes')).default

describe('Rate Limiting', () => {
  const app = new Hono().route('/auth', authRoutes)
  const client = testClient(app) as any

  beforeEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  afterEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  describe('POST /auth/register - Rate Limiting', () => {
    it('should allow up to 5 registration attempts per minute', async () => {
      // First 5 attempts should succeed (with different logins)
      for (let i = 0; i < 5; i++) {
        const res = await client.auth.register.$post({
          json: newAccount(`test${i}@example.com`)
        })

        expect(res.status).toBe(201)
      }
    })

    it('should return 429 after 5 attempts from same IP', async () => {
      // First 5 attempts
      for (let i = 0; i < 5; i++) {
        await client.auth.register.$post({
          json: newAccount(`test${i}@example.com`)
        })
      }

      // 6th attempt should be rate limited
      const res = await client.auth.register.$post({
        json: newAccount('test6@example.com')
      })

      expect(res.status).toBe(429)
      const data: any = await res.json()
      expect(data.error).toContain('Too many requests')
    })

    it('should include Retry-After header when rate limited', async () => {
      // Make 5 requests to hit the limit
      for (let i = 0; i < 5; i++) {
        await client.auth.register.$post({
          json: newAccount(`test${i}@example.com`)
        })
      }

      // 6th request should return 429 with Retry-After
      const res = await client.auth.register.$post({
        json: newAccount('test6@example.com')
      })

      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBeTruthy()
      expect(res.headers.get('X-RateLimit-Limit')).toBe('5')
      expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')
    })
  })

  describe('POST /auth/login - Rate Limiting', () => {
    beforeEach(async () => {
      // Register a test user for login tests
      await addPasswordAccount(sqlite, testUsers.alice)
    })

    it('should allow up to 5 requests per minute (including registration)', async () => {
      // beforeEach already made 1 request (register), so we can make 4 more
      // Total = 5 requests from this IP (1 register + 4 logins)
      for (let i = 0; i < 4; i++) {
        const res = await client.auth.login.$post({
          json: {
            login: testUsers.alice.login,
            password: testUsers.alice.password
          }
        })

        // Should succeed or return 401, but not 429
        expect(res.status).not.toBe(429)
      }
    })

    it('should return 429 after 5 attempts from same IP', async () => {
      // First 5 attempts
      for (let i = 0; i < 5; i++) {
        await client.auth.login.$post({
          json: {
            login: testUsers.alice.login,
            password: testUsers.alice.password
          }
        })
      }

      // 6th attempt should be rate limited
      const res = await client.auth.login.$post({
        json: {
          login: testUsers.alice.login,
          password: testUsers.alice.password
        }
      })

      expect(res.status).toBe(429)
      const data: any = await res.json()
      expect(data.error).toContain('Too many requests')
    })

    it('should include Retry-After header when rate limited', async () => {
      // Make 5 requests to hit the limit
      for (let i = 0; i < 5; i++) {
        await client.auth.login.$post({
          json: {
            login: testUsers.alice.login,
            password: testUsers.alice.password
          }
        })
      }

      // 6th request should return 429 with Retry-After
      const res = await client.auth.login.$post({
        json: {
          login: testUsers.alice.login,
          password: testUsers.alice.password
        }
      })

      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBeTruthy()
      expect(res.headers.get('X-RateLimit-Limit')).toBe('5')
      expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')

      const retryAfter = parseInt(res.headers.get('Retry-After') || '0', 10)
      expect(retryAfter).toBeGreaterThan(0)
      expect(retryAfter).toBeLessThanOrEqual(60)
    })
  })

  describe('Rate Limit Cleanup', () => {
    it('should track rate limit entries', async () => {
      // Make a few requests
      await client.auth.login.$post({
        json: {
          login: 'test@example.com',
          password: 'TestPass123!'
        }
      })

      await client.auth.register.$post({
        json: newAccount('another@example.com')
      })

      const stats = getRateLimitStats()
      expect(stats.ipLimits).toBeGreaterThan(0)
    })

    it('should clear rate limits when clearRateLimits is called', async () => {
      // Make some requests
      for (let i = 0; i < 3; i++) {
        await client.auth.login.$post({
          json: {
            login: 'test@example.com',
            password: 'TestPass123!'
          }
        })
      }

      // Clear limits
      clearRateLimits()

      // Should be able to make 5 more requests without hitting limit
      for (let i = 0; i < 5; i++) {
        const res = await client.auth.login.$post({
          json: {
            login: 'test@example.com',
            password: 'TestPass123!'
          }
        })

        expect([200, 401]).toContain(res.status)
      }
    })
  })

  describe('Rate Limiting with Invalid Requests', () => {
    it('should still apply IP-based rate limiting for invalid JSON', async () => {
      // Make 5 requests with invalid JSON
      for (let i = 0; i < 5; i++) {
        await client.auth.login.$post({
          json: { invalid: 'data' } as any
        })
      }

      // 6th request should be rate limited by IP
      const res = await client.auth.login.$post({
        json: { invalid: 'data' } as any
      })

      expect(res.status).toBe(429)
    })
  })
})
