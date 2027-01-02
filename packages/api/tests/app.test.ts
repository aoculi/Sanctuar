// Checks that need the whole app behind a real server: client address and
// body limits
import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { config } from '../src/config'
import { addPasswordAccount } from './helpers/auth'
import { testUsers } from './helpers/fixtures'
import { clearDatabase, createTestDatabase } from './helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../src/database/db', () => ({ db }))

const { app } = await import('../src/app')
const { clearRateLimits, getRateLimitStats } =
  await import('../src/middleware/rate-limit.middleware')

const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })

// The server may answer before the whole body is sent. Bun's fetch would then
// reuse the connection in a bad state, hence one connection per request.
const baseHeaders = { 'Content-Type': 'application/json', Connection: 'close' }

function post(
  path: string,
  body: string | ReadableStream,
  headers: Record<string, string> = {}
) {
  return fetch(new URL(path, server.url), {
    method: 'POST',
    headers: { ...baseHeaders, ...headers },
    body
  })
}

/** Send the body without a Content-Length */
function chunked(text: string) {
  return new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(text)
      for (let i = 0; i < bytes.length; i += 4096) {
        controller.enqueue(bytes.subarray(i, i + 4096))
      }
      controller.close()
    }
  })
}

describe('API server', () => {
  beforeEach(() => {
    clearDatabase(sqlite)
    clearRateLimits()
  })

  afterAll(() => {
    server.stop(true)
  })

  it.each(['X-Forwarded-For', 'X-Real-IP', 'CF-Connecting-IP'])(
    'does not let %s get around the login rate limit',
    async (header) => {
      const statuses: number[] = []
      for (let i = 0; i < 7; i++) {
        const res = await post(
          '/auth/login',
          JSON.stringify({ login: `user${i}`, password: 'WrongPass123!' }),
          { [header]: `198.51.100.${i}` }
        )
        statuses.push(res.status)
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429])
    }
  )

  it('counts chunked requests against the same client', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      const body = JSON.stringify({ login: `user${i}`, password: 'short' })
      const res = await post('/auth/login', i % 2 ? chunked(body) : body)
      statuses.push(res.status)
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429])
  })

  it('still accepts a chunked login', async () => {
    await addPasswordAccount(sqlite, testUsers.alice)
    const res = await post(
      '/auth/login',
      chunked(JSON.stringify(testUsers.alice))
    )
    expect(res.status).toBe(200)
  })

  it('refuses a large login body before parsing it', async () => {
    const body = JSON.stringify({
      login: 'a'.repeat(config.bodyLimit.auth),
      password: 'ValidPass123!'
    })
    expect((await post('/auth/login', body)).status).toBe(413)
    expect((await post('/auth/register', chunked(body))).status).toBe(413)
    expect(getRateLimitStats().loginLimits).toBe(0)
  })

  it('refuses a chunked request without reading its body first', async () => {
    // A body that never ends: only an answer that does not wait for it arrives
    const endless = () =>
      new ReadableStream({
        start: (controller) => controller.enqueue(new Uint8Array(1024))
      })
    const send = (path: string, method: string) =>
      fetch(new URL(path, server.url), {
        method,
        headers: baseHeaders,
        body: endless(),
        signal: AbortSignal.timeout(2000)
      }).then((res) => res.status)

    expect(await send('/vault/manifest', 'PUT')).toBe(401)
    expect(await send('/unknown', 'POST')).toBe(404)

    for (let i = 0; i < 5; i++) await post('/auth/login', '{}')
    expect(await send('/auth/login', 'POST')).toBe(429)
  })

  it('does not keep an invalid login as a rate limit key', async () => {
    const res = await post(
      '/auth/login',
      JSON.stringify({ login: 'a'.repeat(300), password: 'ValidPass123!' })
    )
    expect(res.status).toBe(400)
    expect(getRateLimitStats().loginLimits).toBe(0)
  })

  it('accepts a manifest of the maximum size but nothing much larger', async () => {
    await addPasswordAccount(sqlite, testUsers.alice)
    const login = await post('/auth/login', JSON.stringify(testUsers.alice))
    const { token } = (await login.json()) as { token: string }

    const put = (ciphertext: string, asStream = false) => {
      const body = JSON.stringify({
        version: 1,
        nonce: Buffer.alloc(24, 1).toString('base64'),
        ciphertext
      })
      return fetch(new URL('/vault/manifest', server.url), {
        method: 'PUT',
        headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
        body: asStream ? chunked(body) : body
      })
    }

    const tooLarge = 'A'.repeat(config.bodyLimit.default)
    expect((await put(tooLarge)).status).toBe(413)
    expect((await put(tooLarge, true)).status).toBe(413)

    // The nonce counts towards the limit
    const largest = Buffer.alloc(config.manifest.maxSize - 24, 2)
    expect((await put(largest.toString('base64'))).ok).toBe(true)
  })
})
