// Limits on guessing passwords and login keys. Per login, and the addresses that
// are exempt from that: known-addresses.test.ts
import { beforeEach, describe, expect, it } from 'bun:test'
import { config } from '../../../src/config'
import { signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import {
  newAccount,
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { manifestBody } from '../../helpers/manifest'

const api = createTestApi()
beforeEach(api.reset)

// That the two share their limit: register.test.ts
describe('the limit per address', () => {
  it.each([
    ['sign-ups', '/auth/register', newAccount, 201],
    [
      'sign-ins',
      '/auth/login',
      (login: string) => ({ login, auth_key: randomLoginKey() }),
      401
    ]
  ])(
    'allows 5 %s per minute, and tells when to try again',
    async (_name, path, body, allowed) => {
      const send = (i: number) =>
        api.request('POST', path, { body: body(`user${i}`) })
      for (let i = 0; i < 5; i++) expect((await send(i)).status).toBe(allowed)

      const res = await send(5)
      expect(res.status).toBe(429)
      expect(res.body.error).toContain('Too many requests')
      expect(res.headers.get('X-RateLimit-Limit')).toBe('5')
      expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')
      const seconds = Number(res.headers.get('Retry-After'))
      expect(seconds).toBeWithin(1, 61)
      expect(res.headers.get('X-RateLimit-Reset')).toBe(String(seconds))
    }
  )
})

describe('requests that prove the password within a session', () => {
  const wrong = { auth_key: randomLoginKey() }
  const wrongChange = () => ({
    ...wrong,
    new_auth_key: randomLoginKey(),
    new_kdf_salt: newKdfSalt(),
    wrapped_mk: randomWrappedMk()
  })
  const requests: [string, () => object, number][] = [
    ['/auth/password', wrongChange, 403],
    [
      '/auth/rekey',
      () => ({
        ...wrongChange(),
        key_id: Buffer.alloc(16, 1).toString('base64'),
        previous_key_id: null,
        old_keys: 'AAAA',
        etag: 'e',
        manifest: manifestBody(2)
      }),
      403
    ],
    ['/auth/delete', () => wrong, 403],
    ['/auth/sessions/end', () => ({ ...wrong, all_others: true }), 403],
    // The account has another login key already
    ['/auth/upgrade', () => ({ ...wrong, password: 'WrongPass1!' }), 409]
  ]

  it('share one limit of 5 per minute', async () => {
    const alice = await signUp(api)
    const other = await signIn(api, alice)
    const sendAll = async (token: string) => {
      const answers = []
      for (const [path, body] of requests) {
        const { status } = await api.request('POST', path, {
          token,
          body: body()
        })
        answers.push([path, status])
      }
      return answers
    }
    const checked = requests.map(([path, , status]) => [path, status])

    expect(await sendAll(alice.token)).toEqual(checked)
    expect(await sendAll(alice.token)).toEqual(
      requests.map(([path]) => [path, 429])
    )
    // A thief with one session cannot use up the attempts of the owner
    expect(await sendAll(other)).toEqual(checked)
  })

  it.each(requests)('limits %s on its own', async (path, body, status) => {
    const { token } = await signUp(api)
    const statuses = []
    for (let i = 0; i < 6; i++) {
      const res = await api.request('POST', path, { token, body: body() })
      statuses.push(res.status)
    }
    expect(statuses).toEqual([...Array(5).fill(status), 429])
  })
})

it.each([
  ['POST', '/auth/upgrade'],
  ['POST', '/auth/password'],
  ['POST', '/auth/delete'],
  ['POST', '/auth/sessions/end'],
  ['PUT', '/pin/device-0123456789ab'],
  ['POST', '/pin/device-0123456789ab/unlock']
])('%s %s refuses a body of more than 16 KB', async (method, path) => {
  const { token } = await signUp(api)
  const send = (size: number) =>
    api.request(method, path, { token, body: 'a'.repeat(size) })
  // The quotes around the text count too. It is no valid input, but is read
  expect(config.bodyLimit.auth).toBe(16 * 1024)
  expect((await send(16 * 1024 - 2)).status).toBe(400)
  const res = await send(16 * 1024 - 1)
  expect(res.status).toBe(413)
  expect(res.body).toEqual({ error: 'Request body too large' })
})
