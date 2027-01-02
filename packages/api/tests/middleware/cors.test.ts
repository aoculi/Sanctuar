import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { app as api } from '../../src/app'
import { cors, isOriginAllowed } from '../../src/middleware/cors.middleware'

describe('isOriginAllowed', () => {
  it.each([
    'http://localhost',
    'http://localhost:5173',
    'http://127.0.0.1:3500',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
    'moz-extension://0b6e2f0c-7d5e-4a53-9d55-0d6e2f0c7d5e'
  ])('accepts %s', (origin) => {
    expect(isOriginAllowed(origin)).toBe(true)
  })

  it.each([
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example',
    'http://localhostx',
    'http://localhost@evil.example',
    'https://evil.example',
    'null',
    ''
  ])('rejects "%s"', (origin) => {
    expect(isOriginAllowed(origin)).toBe(false)
  })
})

describe('cors middleware', () => {
  const app = new Hono().use('*', cors).get('/', (c) => c.text('ok'))
  const get = (origin?: string) =>
    app.request('/', { headers: origin ? { Origin: origin } : {} })

  it('refuses a look-alike of localhost', async () => {
    const res = await get('http://localhost.evil.example')
    expect(res.status).toBe(403)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('reflects an allowed origin', async () => {
    const res = await get('http://localhost:5173')
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(
      'http://localhost:5173'
    )
  })

  it('lets the extension read how long to wait', async () => {
    const res = await get('http://localhost:5173')
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain(
      'Retry-After'
    )
  })

  it('accepts requests without an Origin', async () => {
    expect((await get()).status).toBe(200)
  })
})

describe('CORS of the API', () => {
  // What a browser asks before the extension saves the vault
  const preflight = (origin: string) =>
    api.request('/vault/manifest', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'authorization,if-match'
      }
    })

  it('lets the extension send its requests', async () => {
    const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
    const { status, headers } = await preflight(origin)
    expect(status).toBe(204)
    expect(headers.get('Access-Control-Allow-Origin')).toBe(origin)
    expect(headers.get('Access-Control-Allow-Methods')).toContain('PUT')
    expect(headers.get('Access-Control-Allow-Headers')).toContain('if-match')
  })

  it('refuses those of a website', async () => {
    const { status, headers } = await preflight('https://evil.example')
    expect(status).toBe(403)
    expect(headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
})
