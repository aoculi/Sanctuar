// Slow requests against a real server, as its time limits are what is tested
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { connect } from 'node:net'
import { config } from '../../src/config'
import { getBodyTime } from '../../src/middleware/slow-body.middleware'
import { signUp } from '../helpers/accounts'
import { createTestApi } from '../helpers/api'
import { catchErrors } from '../helpers/console'

const api = createTestApi()

const original = { ...config.slowBody }
// Bun rounds its limits up to a multiple of 4 seconds
const PAUSE_MS = 9_000
let server: ReturnType<typeof Bun.serve>
let token: string

beforeAll(async () => {
  token = (await signUp(api)).token
  server = Bun.serve({ port: 0, idleTimeout: 1, fetch: api.app.fetch })
})
afterAll(() => {
  server.stop(true)
  Object.assign(config.slowBody, original)
})

/** Sends half of the body, pauses, then sends the rest. Resolves with the answer */
function sendSlowly(route: string, { keepAlive = false } = {}) {
  const [method, path] = route.split(' ')
  const body = JSON.stringify({ x: 'a'.repeat(1000) })
  const head = [
    `${method} ${path} HTTP/1.1`,
    'Host: localhost',
    `Authorization: Bearer ${token}`,
    'Content-Type: application/json',
    `Content-Length: ${body.length}`,
    `Connection: ${keepAlive ? 'keep-alive' : 'close'}`
  ].join('\r\n')
  return new Promise<{ answer: string; seconds: number }>((resolve) => {
    const start = Date.now()
    let answer = ''
    const socket = connect(server.port!, '127.0.0.1', () => {
      socket.write(`${head}\r\n\r\n${body.slice(0, 500)}`)
    })
    const rest = setTimeout(() => socket.write(body.slice(500)), PAUSE_MS)
    socket.on('data', (data) => (answer += data))
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(rest)
      resolve({ answer, seconds: (Date.now() - start) / 1000 })
    })
  })
}

describe('a request that arrives slowly', () => {
  it('can finish if it holds the whole vault, and no other can', async () => {
    const [save, rekey, other] = await Promise.all([
      sendSlowly('PUT /vault/manifest', { keepAlive: true }),
      sendSlowly('POST /auth/rekey'),
      sendSlowly('POST /auth/password')
    ])
    // Read completely, and refused only for what is in it
    expect(save.answer).toStartWith('HTTP/1.1 400')
    expect(rekey.answer).toStartWith('HTTP/1.1 400')
    expect(other.answer).toBe('')
    // The usual limit is back for the connection, which is closed when idle
    expect(save.answer).not.toContain('Connection: close')
    expect(save.seconds).toBeLessThan(PAUSE_MS / 1000 + 16)
  }, 40_000)

  it('is given up in the end', async () => {
    Object.assign(config.slowBody, { baseSeconds: 1 })
    const { answer, seconds } = await sendSlowly('PUT /vault/manifest')
    Object.assign(config.slowBody, original)
    expect(answer).toBe('')
    expect(seconds).toBeLessThan(PAUSE_MS / 1000)
  }, 30_000)

  it('cannot be kept open without a session', async () => {
    const errors = catchErrors()
    const valid = token
    token = 'nope'
    const { answer, seconds } = await sendSlowly('PUT /vault/manifest')
    token = valid
    expect(answer).toStartWith('HTTP/1.1 401')
    expect(errors).toEqual([
      'Token verification failed: Invalid or expired token'
    ])
    expect(seconds).toBeLessThan(PAUSE_MS / 1000)
  }, 30_000)
})

it('gets more time than the extension waits, up to the size limit', () => {
  const size = 7_000_000
  expect(getBodyTime(size)).toBeGreaterThan(30 + size / 10_000)
  expect(getBodyTime(1e12)).toBe(getBodyTime(config.bodyLimit.default))
})
