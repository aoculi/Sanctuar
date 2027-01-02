/**
 * The unit tests talk to a fake server (tests/helpers/fake-auth-server.ts), for
 * what is hard to cause with the real one. This asks both the same questions, and
 * they have to give the same answers: status, texts, codes and fields.
 *
 * Not compared, as the fake does not do it: checking the input (400) and the size
 * (413), and limits other than the one on signing up and in.
 */
import { describe, expect, it } from 'vitest'

import { FakeAuthServer } from '../helpers/fake-auth-server'
import { browserFetch } from './support/network'
import { server } from './support/server'
import { DAY, MINUTE, SECOND, wait } from './support/steps'

type Options = { token?: string; body?: object; ifMatch?: string }
type Answer = { status: number; body: any; retryAfter: boolean }
type Ask = (route: string, options?: Options) => Promise<Answer>

/** Values that must be the same. Others are random: only their type is compared */
const EXACT = new Set([
  'error',
  'code',
  'ok',
  'valid',
  'current',
  'auth_scheme',
  'attempts_left',
  'ended',
  'version',
  'algo',
  'm',
  't',
  'p',
  'key_id',
  'old_keys',
  'browser',
  'os',
  'share',
  'nonce',
  'ciphertext',
  'size'
])

function shape(value: unknown, name = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => shape(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, field]) => field !== undefined)
        .map(([key, field]) => [key, shape(field, key)])
    )
  }
  return value === null || EXACT.has(name) ? value : typeof value
}

const toAnswer = async (response: Response): Promise<Answer> => {
  const text = await response.text()
  return {
    status: response.status,
    // No route: the real one answers with a text
    body: /^[{[]/.test(text) ? JSON.parse(text) : undefined,
    retryAfter: response.headers.has('Retry-After')
  }
}

const toInit = (route: string, { token, body, ifMatch }: Options) => ({
  method: route.split(' ')[0],
  body: body && JSON.stringify(body),
  headers: {
    'Content-Type': 'application/json',
    ...(token && { Authorization: `Bearer ${token}` }),
    ...(ifMatch && { 'If-Match': ifMatch })
  } as Record<string, string>
})

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'

let scenario = 0

/** Do the same on both servers, and compare every answer */
async function compare(
  story: (
    ask: Ask,
    login: string,
    makeOlder: (password: string) => unknown,
    endBySelf: (what: 'access token' | 'session') => unknown
  ) => Promise<void>
) {
  const run = async (
    send: Ask,
    { makeOlder }: Pick<typeof server, 'makeOlder'> | FakeAuthServer,
    endBySelf: (what: 'access token' | 'session') => unknown
  ) => {
    const answers: Record<string, unknown> = {}
    let step = 0
    await story(
      async (route, options) => {
        const answer = await send(route, options)
        // Without the ids in the path, which are random
        answers[`${++step}. ${route.replace(/\/s_?[\w-]+$/, '/…')}`] = {
          status: answer.status,
          retryAfter: answer.retryAfter,
          body: shape(answer.body)
        }
        return answer
      },
      login,
      (password) => makeOlder(login, password),
      endBySelf
    )
    return answers
  }
  const login = `sam${++scenario}@example.com`
  const address = `10.9.0.${scenario}`

  const fake = new FakeAuthServer()
  fake.triesLeft = 5
  const real = await run(
    async (route, options = {}) =>
      toAnswer(
        await browserFetch(
          new URL(`http://127.0.0.1:${server.port}${route.split(' ')[1]}`),
          toInit(route, options),
          { address, userAgent: USER_AGENT }
        )
      ),
    server,
    (what) => wait(what === 'session' ? 31 * DAY : 61 * MINUTE)
  )
  const pretended = await run(
    async (route, options = {}) =>
      toAnswer(
        await fake.fetch(
          `http://fake${route.split(' ')[1]}`,
          toInit(route, options)
        )
      ),
    fake,
    (what) => {
      if (what === 'session') fake.endSessions(() => true, 'session_expired')
      else fake.sessions.forEach((session) => (session.tokenExpired = true))
    }
  )
  expect(pretended).toEqual(real)
}

const base64 = (length: number, fill: number) =>
  Buffer.alloc(length, fill).toString('base64')

const KEY = base64(32, 1)
const NEW_KEY = base64(32, 2)
const WRAPPED = base64(72, 3)
const OTHER_WRAPPED = base64(72, 4)
const PROOF = base64(32, 5)
const PIN_ID = 'p'.repeat(32)

const passwordChange = (auth_key = KEY) => ({
  auth_key,
  new_auth_key: NEW_KEY,
  new_kdf_salt: base64(32, 9),
  wrapped_mk: OTHER_WRAPPED
})

const newAccount = (login: string) => ({
  login,
  auth_key: KEY,
  kdf_salt: base64(32, 6),
  hkdf_salt: base64(16, 7)
})

/** Sign up, and give the vault its key as a first unlock does */
async function setUp(ask: Ask, login: string) {
  const { body } = await ask('POST /auth/register', { body: newAccount(login) })
  const token: string = body.token
  await ask('POST /user/wmk', {
    token,
    body: { wrapped_mk: WRAPPED, label: 'mk' }
  })
  return token
}

const save = (version: number, fill = version) => ({
  version,
  nonce: base64(24, fill),
  ciphertext: base64(40, fill)
})

/** A vault with this many versions. Returns the ETag of the last one */
async function fillVault(ask: Ask, token: string, versions: number) {
  let etag: string | undefined
  for (let version = 1; version <= versions; version++) {
    const { body } = await ask('PUT /vault/manifest', {
      token,
      body: save(version),
      ifMatch: etag
    })
    etag = body.etag
  }
  return etag!
}

describe('The fake server answers like the real one', () => {
  it('to signing up and in', () =>
    compare(async (ask, login) => {
      await ask('GET /')
      await ask('POST /auth/prelogin', { body: { login } })
      await ask('POST /auth/register', { body: newAccount(login) })
      await ask('POST /auth/register', { body: newAccount(login) })
      await ask('POST /auth/prelogin', { body: { login } })
      await ask('POST /auth/login', { body: { login, auth_key: NEW_KEY } })
      await ask('POST /auth/login', { body: { login, password: 'a password' } })
      await ask('POST /auth/login', { body: { login, auth_key: KEY } })
      // One too many
      await ask('POST /auth/login', { body: { login, auth_key: KEY } })
      await ask('POST /auth/register', { body: newAccount(`x${login}`) })
    }))

  it('about the session', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      await ask('GET /auth/session', { token })
      await ask('GET /auth/session')
      await ask('GET /auth/session', { token: 'nonsense' })
      const { body } = await ask('POST /auth/refresh', { token })
      await ask('GET /auth/session', { token: body.token })
      await ask('GET /auth/sessions', { token: body.token })
      await ask('POST /auth/logout', { token: body.token })
      await ask('GET /auth/session', { token: body.token })
      await ask('POST /auth/refresh', { token: body.token })
      await ask('POST /auth/logout', { token: body.token })
    }))

  it('to ending other sessions', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      const signIn = async () => {
        // The list is in the order of use
        await wait(SECOND)
        const { body } = await ask('POST /auth/login', {
          body: { login, auth_key: KEY }
        })
        return body.token as string
      }
      const second = await signIn()
      const third = await signIn()
      const { body } = await ask('GET /auth/sessions', { token })
      const mine = body.sessions.find((s: any) => s.current).id
      const other = body.sessions.find((s: any) => !s.current).id
      const end = (input: object, auth_key = KEY) =>
        ask('POST /auth/sessions/end', { token, body: { auth_key, ...input } })
      await end({ session_id: other }, NEW_KEY)
      await end({ session_id: mine })
      await end({ session_id: other })
      await end({ session_id: 'unknown' })
      await ask('DELETE /auth/sessions', { token })
      await ask(`DELETE /auth/sessions/${other}`, { token })
      await ask('POST /auth/logout', { token: second })
      await ask('GET /vault', { token: third })
    }))

  it('to signing out all other devices', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      const { body } = await ask('POST /auth/login', {
        body: { login, auth_key: KEY }
      })
      await ask('POST /auth/sessions/end', {
        token,
        body: { auth_key: KEY, all_others: true }
      })
      await ask('GET /vault', { token: body.token })
      await ask('GET /vault', { token })
    }))

  it('to a device that comes back after an hour, and after a month', () =>
    compare(async (ask, login, _makeOlder, endBySelf) => {
      const token = await setUp(ask, login)
      await endBySelf('access token')
      await ask('GET /vault', { token })
      const { body } = await ask('POST /auth/refresh', { token })
      await ask('GET /vault', { token: body.token })
      await endBySelf('session')
      for (const route of [
        'GET /vault',
        'GET /auth/session',
        'POST /auth/refresh',
        'POST /auth/logout'
      ]) {
        await ask(route, { token: body.token })
      }
      server.takeErrors()
    }))

  it('about the vault and its key', () =>
    compare(async (ask, login) => {
      const { body } = await ask('POST /auth/register', {
        body: newAccount(login)
      })
      const token: string = body.token
      await ask('GET /vault', { token })
      await ask('GET /vault/manifest', { token })
      await ask('GET /vault/keys', { token })
      await ask('GET /vault/history', { token })
      for (const wrapped_mk of [WRAPPED, WRAPPED, OTHER_WRAPPED]) {
        await ask('POST /user/wmk', {
          token,
          body: { wrapped_mk, label: 'mk' }
        })
      }
      await ask('GET /nothing', { token })
      // It also writes the last refusal to its log
      server.takeErrors()
    }))

  it('to saving the vault', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      const put = (body: object, ifMatch?: string) =>
        ask('PUT /vault/manifest', { token, body, ifMatch })
      await put(save(1))
      await ask('GET /vault/manifest', { token })
      // Without knowing what is there, and from an older version
      await put(save(2))
      await put(save(2), 'something-else')
      const { body } = await ask('GET /vault/manifest', { token })
      // A version that does not follow, and one that was saved before
      await put(save(4), body.etag)
      await put({ ...save(2), ...save(1), version: 2 }, body.etag)
      const second = await put(save(2), body.etag)
      await put(save(3), body.etag)
      await put(save(3), second.body.etag)
      await ask('GET /vault/manifest', { token })
    }))

  it('about earlier versions of the vault', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      await fillVault(ask, token, 3)
      await ask('GET /vault/history', { token })
      // 3 is the current one
      for (const version of [1, 2, 3, 4]) {
        await ask(`GET /vault/history/${version}`, { token })
        await ask(`GET /vault/lineage/${version}`, { token })
      }
    }))

  it('to an account from before login keys', () =>
    compare(async (ask, login, makeOlder) => {
      const password = 'a long password'
      const { body } = await ask('POST /auth/register', {
        body: newAccount(login)
      })
      const token: string = body.token
      await makeOlder(password)
      const upgrade = (auth_key: string, sent = password) =>
        ask('POST /auth/upgrade', { token, body: { password: sent, auth_key } })
      await upgrade(KEY)
      await ask('POST /user/wmk', {
        token,
        body: { wrapped_mk: WRAPPED, label: 'mk' }
      })
      await ask('POST /auth/prelogin', { body: { login } })
      await ask('POST /auth/login', { body: { login, auth_key: KEY } })
      await ask('POST /auth/login', { body: { login, password: 'wrong one' } })
      await ask('POST /auth/login', { body: { login, password } })
      // What needs a login key
      await ask('POST /auth/password', { token, body: passwordChange() })
      await ask('POST /auth/delete', { token, body: { auth_key: KEY } })
      await ask('POST /auth/sessions/end', {
        token,
        body: { auth_key: KEY, all_others: true }
      })
      await ask('GET /auth/session', { token })
      await wait(MINUTE)
      await upgrade(KEY, 'not the password')
      await upgrade(KEY)
      await upgrade(KEY)
      await upgrade(NEW_KEY)
      await ask('POST /auth/login', { body: { login, password } })
    }))

  it('to the PIN', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      const unlock = (proof: string) =>
        ask(`POST /pin/${PIN_ID}/unlock`, { token, body: { proof } })
      const set = () =>
        ask(`PUT /pin/${PIN_ID}`, {
          token,
          body: { proof: PROOF, share: base64(32, 8) }
        })
      await unlock(PROOF)
      await set()
      await unlock(KEY)
      await unlock(PROOF)
      for (let wrong = 1; wrong <= 4; wrong++) await unlock(KEY)
      await unlock(PROOF)
      await set()
      await ask(`DELETE /pin/${PIN_ID}`, { token })
      await ask(`DELETE /pin/${PIN_ID}`, { token })
      await unlock(PROOF)
    }))

  it('to a password change that keeps the vault key', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      await ask('POST /auth/password', {
        token,
        body: passwordChange(base64(32, 99))
      })
      const { body } = await ask('POST /auth/password', {
        token,
        body: passwordChange()
      })
      await ask('GET /auth/session', { token })
      await ask('GET /auth/session', { token: body.token })
      await ask('POST /auth/login', { body: { login, auth_key: KEY } })
      await ask('POST /auth/login', { body: { login, auth_key: NEW_KEY } })
    }))

  it('to a password change with a new vault key', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      const etag = await fillVault(ask, token, 2)
      await ask(`PUT /pin/${PIN_ID}`, {
        token,
        body: { proof: PROOF, share: base64(32, 8) }
      })
      const rekey = (change: object, auth_key = KEY) =>
        ask('POST /auth/rekey', {
          token,
          body: {
            ...passwordChange(auth_key),
            key_id: base64(16, 10),
            previous_key_id: null,
            old_keys: base64(50, 11),
            etag,
            manifest: save(3),
            ...change
          }
        })
      await rekey({}, base64(32, 99))
      await rekey({ etag: 'older' })
      await rekey({ previous_key_id: base64(16, 12) })
      const { body } = await rekey({})
      const now: string = body.token
      await ask('GET /vault', { token })
      await ask('GET /vault/keys', { token: now })
      await ask('GET /vault/manifest', { token: now })
      await ask(`POST /pin/${PIN_ID}/unlock`, {
        token: now,
        body: { proof: PROOF }
      })
      // A device that still has the old key
      const put = (key: object) =>
        ask('PUT /vault/manifest', {
          token: now,
          body: { ...save(4), ...key },
          ifMatch: body.manifest_etag
        })
      await put({})
      await put({ key_id: base64(16, 12) })
      await put({ key_id: base64(16, 10) })
    }))

  it('to deleting the account', () =>
    compare(async (ask, login) => {
      const token = await setUp(ask, login)
      await fillVault(ask, token, 2)
      const { body } = await ask('POST /auth/login', {
        body: { login, auth_key: KEY }
      })
      const remove = (auth_key: string) =>
        ask('POST /auth/delete', { token, body: { auth_key } })
      await remove(NEW_KEY)
      await remove(KEY)
      await remove(KEY)
      await ask('POST /auth/refresh', { token: body.token })
      await ask('POST /auth/login', { body: { login, auth_key: KEY } })
      await ask('POST /auth/register', { body: newAccount(login) })
    }))
})
