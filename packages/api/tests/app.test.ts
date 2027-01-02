// Checks that need the whole app behind a real server: client address and
// body limits
import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import path from 'node:path'
import { config } from '../src/config'
import { getRateLimitStats } from '../src/middleware/rate-limit.middleware'
import { signUp } from './helpers/accounts'
import { createTestApi } from './helpers/api'

const api = createTestApi()
const { app } = api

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
  beforeEach(api.reset)

  afterAll(() => {
    server.stop(true)
  })

  it.each(['X-Forwarded-For', 'X-Real-IP', 'CF-Connecting-IP'])(
    'does not let %s get around the login rate limit',
    async (header) => {
      // The warning about it: 'behind a reverse proxy' below
      spyOn(console, 'warn').mockImplementation(() => {})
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
    const { login, loginKey } = await signUp(api)
    const body = JSON.stringify({ login, auth_key: loginKey })
    expect((await post('/auth/login', chunked(body))).status).toBe(200)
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

  // The exact limit of a vault: manifest-put.test.ts
  it('refuses a body of more than 8 MB, however it is sent', async () => {
    const { token } = await signUp(api)
    const body = JSON.stringify({
      version: 1,
      nonce: Buffer.alloc(24, 1).toString('base64'),
      ciphertext: 'A'.repeat(config.bodyLimit.default)
    })
    for (const sent of [body, chunked(body)]) {
      const res = await fetch(new URL('/vault/manifest', server.url), {
        method: 'PUT',
        headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
        body: sent
      })
      expect(res.status).toBe(413)
    }
  })
})

/**
 * Send 7 logins in a fresh process, which reads TRUSTED_PROXIES when it starts.
 * Each comes from another client, according to X-Forwarded-For
 */
function logInBehindProxy(trustedProxies: string) {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      '-e',
      `await import('./tests/preload.ts')
       const { app } = await import('./src/app')
       const server = Bun.serve({
         port: 0, hostname: '127.0.0.1', fetch: app.fetch
       })
       const statuses = []
       for (let i = 0; i < 7; i++) {
         const res = await fetch(new URL('/auth/login', server.url), {
           method: 'POST',
           headers: {
             'Content-Type': 'application/json',
             'X-Forwarded-For': '198.51.100.' + i
           },
           body: '{}'
         })
         statuses.push(res.status)
       }
       process.stdout.write(JSON.stringify(statuses))
       process.exit()`
    ],
    cwd: path.resolve(import.meta.dir, '..'),
    env: { PATH: process.env.PATH ?? '', TRUSTED_PROXIES: trustedProxies }
  })
  return {
    statuses: JSON.parse(result.stdout.toString()),
    warnings: result.stderr.toString().trim().split('\n').filter(Boolean)
  }
}

describe('behind a reverse proxy', () => {
  it('limits each client on its own once the proxy is trusted', () => {
    const { statuses, warnings } = logInBehindProxy('127.0.0.1')
    expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 400])
    expect(warnings).toEqual([])
  })

  it('limits all clients together until then, and warns once', () => {
    const { statuses, warnings } = logInBehindProxy('')
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429, 429])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('add it to TRUSTED_PROXIES')
  })
})
