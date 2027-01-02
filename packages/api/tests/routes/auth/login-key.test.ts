// Accounts that log in with a key derived from the password
import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { Algorithm, hash } from '@node-rs/argon2'
import { config } from '../../../src/config'
import { hashLoginKey } from '../../../src/libs/login-key'
import { addPasswordAccount } from '../../helpers/auth'
import { testUsers } from '../../helpers/fixtures'
import {
  deriveKeys,
  newHkdfSalt,
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk,
  unwrapMasterKey,
  wrapMasterKey
} from '../../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../../src/database/db', () => ({ db }))

const { app } = await import('../../../src/app')
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')
const { createSession } =
  await import('../../../src/repositories/session.repository')

const { alice, bob } = testUsers

function request(method: string, path: string, body?: unknown, token?: string) {
  clearRateLimits()
  return rawRequest(method, path, body, token)
}
function rawRequest(
  method: string,
  path: string,
  body?: unknown,
  token?: string
) {
  return app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
}
const post = (path: string, body: unknown, token?: string) =>
  request('POST', path, body, token)
const json = async (res: Response | Promise<Response>) =>
  (await (await res).json()) as any

type StoredUser = Record<
  'auth_scheme' | 'auth_hash' | 'kdf_salt' | 'hkdf_salt' | 'wmk_ciphertext',
  unknown
>
const storedUser = () =>
  sqlite.query<StoredUser, []>('SELECT * FROM users').get()!
const sessionCount = () =>
  sqlite.query<{ n: number }, []>('SELECT count(*) AS n FROM sessions').get()!.n
const sessionStatus = async (token: string) =>
  (await request('GET', '/auth/session', undefined, token)).status

/** New account with a login key, logged in, with its master key uploaded */
async function createLoginKeyAccount({ login, password } = alice) {
  const kdfSalt = newKdfSalt()
  const hkdfSalt = newHkdfSalt()
  const keys = await deriveKeys(password, kdfSalt)
  const registered = await post('/auth/register', {
    login,
    auth_key: keys.loginKey,
    kdf_salt: kdfSalt,
    hkdf_salt: hkdfSalt
  })
  expect(registered.status).toBe(201)
  const { token } = await json(
    post('/auth/login', { login, auth_key: keys.loginKey })
  )
  const masterKey = randomBytes(32)
  const wrappedMk = wrapMasterKey(masterKey, keys.uek)
  await post('/user/wmk', { wrapped_mk: wrappedMk }, token)
  return { ...keys, kdfSalt, hkdfSalt, token, masterKey, wrappedMk }
}

/** Account from before login keys, logged in, with its master key uploaded */
async function createPasswordAccount() {
  await addPasswordAccount(sqlite, alice)
  const { token, kdf } = await json(post('/auth/login', alice))
  const keys = await deriveKeys(alice.password, kdf.salt)
  const masterKey = randomBytes(32)
  const wrappedMk = wrapMasterKey(masterKey, keys.uek)
  await post('/user/wmk', { wrapped_mk: wrappedMk }, token)
  return { ...keys, kdf, token, masterKey, wrappedMk }
}

beforeEach(() => {
  clearDatabase(sqlite)
  clearRateLimits()
})

describe('POST /auth/prelogin', () => {
  const prelogin = (login: string) => json(post('/auth/prelogin', { login }))

  it('returns the salt of an account with a login key', async () => {
    const { kdfSalt } = await createLoginKeyAccount()
    const expected = { auth_scheme: 2, salt: kdfSalt }
    expect(await prelogin(alice.login)).toEqual(expected)
    // Same trimming as register and login
    expect(await prelogin(`  ${alice.login} `)).toEqual(expected)
  })

  it('announces a password account without giving its salt', async () => {
    await createPasswordAccount()
    expect(await prelogin(alice.login)).toEqual({ auth_scheme: 1, salt: null })
  })

  it('answers for an unknown login as for a real one', async () => {
    const first = await prelogin('nobody')
    expect(first.auth_scheme).toBe(2)
    expect(Buffer.from(first.salt, 'base64')).toHaveLength(32)
    expect(Object.keys(first)).toEqual(['auth_scheme', 'salt'])
    expect(await prelogin('nobody')).toEqual(first)
    expect((await prelogin('nobody else')).salt).not.toBe(first.salt)
  })

  it('has its own limit, which does not use up login attempts', async () => {
    const { loginKey } = await createLoginKeyAccount()
    clearRateLimits()
    const { maxAttempts } = config.rateLimit.prelogin
    for (let i = 0; i < maxAttempts; i++) {
      const res = await rawRequest('POST', '/auth/prelogin', alice)
      expect(res.status).toBe(200)
    }
    const limited = await rawRequest('POST', '/auth/prelogin', alice)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBeTruthy()

    const login = { login: alice.login, auth_key: loginKey }
    expect((await rawRequest('POST', '/auth/login', login)).status).toBe(200)
  })

  it('rejects oversized bodies', async () => {
    const res = await post('/auth/prelogin', { login: 'a'.repeat(20_000) })
    expect(res.status).toBe(413)
  })
})

describe('register and login with a login key', () => {
  it('stores the salts of the client and only a hash of the key', async () => {
    const { loginKey, kdfSalt, hkdfSalt } = await createLoginKeyAccount()
    const user = storedUser()
    expect(user.auth_scheme).toBe(2)
    expect(user.auth_hash).toStartWith('sha256$')
    expect(user.auth_hash).not.toContain(loginKey)
    expect(Buffer.from(user.kdf_salt as Buffer).toString('base64')).toBe(
      kdfSalt
    )
    expect(Buffer.from(user.hkdf_salt as Buffer).toString('base64')).toBe(
      hkdfSalt
    )
  })

  it('returns what the client needs to open the vault', async () => {
    const account = await createLoginKeyAccount()
    const res = await post('/auth/login', {
      login: alice.login,
      auth_key: account.loginKey
    })
    expect(res.status).toBe(200)
    const data = await json(res)
    expect(data.auth_scheme).toBe(2)
    expect(data.kdf.salt).toBe(account.kdfSalt)
    expect(data.kdf.hkdf_salt).toBe(account.hkdfSalt)
    expect(unwrapMasterKey(data.wrapped_mk, account.uek)).toEqual(
      account.masterKey
    )
    expect(await sessionStatus(data.token)).toBe(200)
  })

  it('refuses a wrong key and an unknown login the same way', async () => {
    await createLoginKeyAccount()
    for (const login of [alice.login, 'nobody']) {
      const res = await post('/auth/login', {
        login,
        auth_key: randomLoginKey()
      })
      expect(res.status).toBe(401)
      expect((await json(res)).error).toBe('Invalid credentials')
    }
  })

  it('refuses a login key for a password account', async () => {
    const { loginKey } = await createPasswordAccount()
    const res = await post('/auth/login', {
      login: alice.login,
      auth_key: loginKey
    })
    expect(res.status).toBe(401)
  })

  it('tells older extensions to update, and opens no session', async () => {
    await createLoginKeyAccount()
    const before = sessionCount()
    const res = await post('/auth/login', alice)
    expect(res.status).toBe(409)
    expect((await json(res)).error).toContain('Update the extension')
    expect(sessionCount()).toBe(before)
  })

  it('refuses to register a login that exists', async () => {
    await createLoginKeyAccount()
    const res = await post('/auth/register', {
      login: alice.login,
      auth_key: randomLoginKey(),
      kdf_salt: newKdfSalt(),
      hkdf_salt: newHkdfSalt()
    })
    expect(res.status).toBe(409)
  })

  it('answers 409 to all but one of several registrations at once', async () => {
    const body = () => ({
      login: alice.login,
      auth_key: randomLoginKey(),
      kdf_salt: newKdfSalt(),
      hkdf_salt: newHkdfSalt()
    })
    const responses = await Promise.all(
      [1, 2, 3].map(() => rawRequest('POST', '/auth/register', body()))
    )
    expect(responses.map((res) => res.status).sort()).toEqual([201, 409, 409])
  })

  it('rejects malformed keys, missing salts and a password sent along', async () => {
    const valid = {
      login: alice.login,
      auth_key: randomLoginKey(),
      kdf_salt: newKdfSalt(),
      hkdf_salt: newHkdfSalt()
    }
    const shortKey = randomBytes(31).toString('base64')
    const cases: [object, string][] = [
      [{ ...valid, auth_key: shortKey }, 'auth_key'],
      [{ ...valid, auth_key: ` ${valid.auth_key}` }, 'auth_key'],
      [{ ...valid, auth_key: null }, 'auth_key'],
      [{ ...valid, kdf_salt: undefined }, 'kdf_salt'],
      [{ ...valid, kdf_salt: newHkdfSalt() }, 'kdf_salt'],
      [{ ...valid, hkdf_salt: undefined }, 'hkdf_salt'],
      [{ ...valid, password: alice.password }, 'password'],
      [{ ...valid, auth_key: undefined }, 'auth_key']
    ]
    for (const [body, field] of cases) {
      const res = await post('/auth/register', body)
      expect(res.status).toBe(400)
      expect(Object.keys((await json(res)).details)).toEqual([field])
    }
    expect(storedUser()).toBeNull()

    const both = { ...alice, auth_key: valid.auth_key }
    expect((await post('/auth/login', both)).status).toBe(400)
  })
})

describe('registering with a password, as earlier extensions do', () => {
  it('is refused with a message they can show', async () => {
    for (const password of [alice.password, 'short']) {
      const res = await post('/auth/register', { login: alice.login, password })
      expect(res.status).toBe(400)
      const answer = await json(res)
      expect(answer.error).toContain('newer version of the extension')
      expect(JSON.stringify(answer)).not.toContain(password)
    }
    expect(storedUser()).toBeNull()
  })
})

describe('POST /auth/upgrade', () => {
  const upgrade = (password: string, loginKey: string, token?: string) =>
    post('/auth/upgrade', { password, auth_key: loginKey }, token)

  it('switches the login and nothing else', async () => {
    const account = await createPasswordAccount()
    const before = storedUser()
    const res = await upgrade(alice.password, account.loginKey, account.token)
    expect(res.status).toBe(200)

    const after = storedUser()
    expect(after.auth_scheme).toBe(2)
    expect(after.kdf_salt).toEqual(before.kdf_salt)
    expect(after.hkdf_salt).toEqual(before.hkdf_salt)
    expect(after.wmk_ciphertext).toEqual(before.wmk_ciphertext)
    expect(await sessionStatus(account.token)).toBe(200)

    // From now on: salt from prelogin, login key, same master key
    const { salt } = await json(post('/auth/prelogin', { login: alice.login }))
    const keys = await deriveKeys(alice.password, salt)
    const login = await json(
      post('/auth/login', { login: alice.login, auth_key: keys.loginKey })
    )
    expect(unwrapMasterKey(login.wrapped_mk, keys.uek)).toEqual(
      account.masterKey
    )
    expect((await post('/auth/login', alice)).status).toBe(409)
  })

  it('succeeds again with the same key, and refuses another one', async () => {
    const { loginKey, token } = await createPasswordAccount()
    await upgrade(alice.password, loginKey, token)
    const hash = storedUser().auth_hash
    expect((await upgrade(alice.password, loginKey, token)).status).toBe(200)
    expect(
      (await upgrade(alice.password, randomLoginKey(), token)).status
    ).toBe(409)
    expect(storedUser().auth_hash).toBe(hash)
  })

  it('needs the right password and a session', async () => {
    const { loginKey, token } = await createPasswordAccount()
    // 403: a 401 would mean that the session ended
    expect((await upgrade('WrongPass1!', loginKey, token)).status).toBe(403)
    expect((await upgrade(alice.password, loginKey)).status).toBe(401)
    expect(storedUser().auth_scheme).toBe(1)
  })

  it('refuses an account without a wrapped master key', async () => {
    await addPasswordAccount(sqlite, alice)
    const { token } = await json(post('/auth/login', alice))
    const res = await upgrade(alice.password, randomLoginKey(), token)
    expect(res.status).toBe(409)
    expect(storedUser().auth_scheme).toBe(1)
  })

  it('works while a login moves the old hash to new parameters', async () => {
    const { loginKey, token } = await createPasswordAccount()
    sqlite.run('UPDATE users SET auth_hash = ?', [
      await hash(alice.password, {
        algorithm: Algorithm.Argon2id,
        memoryCost: 8192,
        timeCost: 1
      })
    ])
    clearRateLimits()
    const body = { password: alice.password, auth_key: loginKey }
    const [login, upgraded] = await Promise.all([
      rawRequest('POST', '/auth/login', alice),
      rawRequest('POST', '/auth/upgrade', body, token)
    ])
    expect(upgraded.status).toBe(200)
    expect(storedUser().auth_scheme).toBe(2)
    expect([200, 409]).toContain(login.status)
  })

  it('limits password guesses with a stolen session', async () => {
    const { loginKey, token } = await createPasswordAccount()
    clearRateLimits()
    const body = { password: 'WrongPass1!', auth_key: loginKey }
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      statuses.push(
        (await rawRequest('POST', '/auth/upgrade', body, token)).status
      )
    }
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429])
  })
})

describe('POST /auth/password', () => {
  async function newCredentials(password: string, masterKey: Buffer) {
    const salt = newKdfSalt()
    const keys = await deriveKeys(password, salt)
    return {
      ...keys,
      body: {
        new_auth_key: keys.loginKey,
        new_kdf_salt: salt,
        wrapped_mk: wrapMasterKey(masterKey, keys.uek)
      }
    }
  }

  it('keeps the master key and ends every other session', async () => {
    const account = await createLoginKeyAccount()
    const other = await json(
      post('/auth/login', { login: alice.login, auth_key: account.loginKey })
    )
    await createLoginKeyAccount(bob)
    const next = await newCredentials('NewPassword1!', account.masterKey)

    const res = await post(
      '/auth/password',
      { auth_key: account.loginKey, ...next.body },
      account.token
    )
    expect(res.status).toBe(200)
    const data = await json(res)
    expect(data.kdf.salt).toBe(next.body.new_kdf_salt)
    // The vault keys are derived with this one, so it must not change
    expect(data.kdf.hkdf_salt).toBe(account.hkdfSalt)
    expect(unwrapMasterKey(data.wrapped_mk, next.uek)).toEqual(
      account.masterKey
    )

    expect(await sessionStatus(data.token)).toBe(200)
    expect(await sessionStatus(account.token)).toBe(401)
    expect(await sessionStatus(other.token)).toBe(401)
    expect((await post('/auth/refresh', undefined, other.token)).status).toBe(
      401
    )
    const live = sqlite
      .query<
        { n: number },
        []
      >('SELECT count(*) AS n FROM sessions WHERE revoked_at IS NULL')
      .get()!.n
    expect(live).toBe(2) // the new one, and Bob's

    const login = (auth_key: string) =>
      post('/auth/login', { login: alice.login, auth_key })
    expect((await login(account.loginKey)).status).toBe(401)
    expect((await login(next.loginKey)).status).toBe(200)
  })

  it('changes nothing when the current key is wrong', async () => {
    const account = await createLoginKeyAccount()
    const before = storedUser()
    const { body } = await newCredentials('NewPassword1!', account.masterKey)
    const res = await post(
      '/auth/password',
      { auth_key: randomLoginKey(), ...body },
      account.token
    )
    expect(res.status).toBe(403)
    expect(storedUser()).toEqual(before)
    expect(await sessionStatus(account.token)).toBe(200)
  })

  it('refuses credentials that would lock the user out', async () => {
    const account = await createLoginKeyAccount()
    const before = storedUser()
    const { body } = await newCredentials('NewPassword1!', account.masterKey)
    const send = async (overrides: object) =>
      (
        await post(
          '/auth/password',
          { auth_key: account.loginKey, ...body, ...overrides },
          account.token
        )
      ).status

    expect(await send({ new_auth_key: account.loginKey })).toBe(400)
    expect(await send({ wrapped_mk: account.wrappedMk })).toBe(409)
    expect(await send({ wrapped_mk: randomBytes(56).toString('base64') })).toBe(
      400
    )
    expect(await send({ new_kdf_salt: undefined })).toBe(400)
    expect(storedUser()).toEqual(before)
  })

  it('lets only one of two changes at the same time through', async () => {
    const account = await createLoginKeyAccount()
    const first = await newCredentials('NewPassword1!', account.masterKey)
    const second = await newCredentials('NewPassword2!', account.masterKey)
    clearRateLimits()
    const responses = await Promise.all(
      [first, second].map(({ body }) =>
        rawRequest(
          'POST',
          '/auth/password',
          { auth_key: account.loginKey, ...body },
          account.token
        )
      )
    )
    expect(responses.filter((res) => res.status === 200)).toHaveLength(1)

    // Salt, login key and wrapped key all come from the same request
    const winner = responses[0].status === 200 ? first : second
    const login = await post('/auth/login', {
      login: alice.login,
      auth_key: winner.loginKey
    })
    expect(login.status).toBe(200)
    const data = await json(login)
    expect(data.kdf.salt).toBe(winner.body.new_kdf_salt)
    expect(unwrapMasterKey(data.wrapped_mk, winner.uek)).toEqual(
      account.masterKey
    )
  })

  it('refuses password accounts and accounts without a vault key', async () => {
    const old = await createPasswordAccount()
    const body = {
      auth_key: old.loginKey,
      new_auth_key: randomLoginKey(),
      new_kdf_salt: newKdfSalt(),
      wrapped_mk: randomWrappedMk()
    }
    expect((await post('/auth/password', body, old.token)).status).toBe(409)

    const account = await createLoginKeyAccount(bob)
    sqlite.run(
      'UPDATE users SET wmk_nonce = NULL, wmk_ciphertext = NULL WHERE login = ?',
      [bob.login]
    )
    const res = await post(
      '/auth/password',
      { ...body, auth_key: account.loginKey },
      account.token
    )
    expect(res.status).toBe(409)
  })

  it('needs a session', async () => {
    const account = await createLoginKeyAccount()
    const { body } = await newCredentials('NewPassword1!', account.masterKey)
    const res = await post('/auth/password', {
      auth_key: account.loginKey,
      ...body
    })
    expect(res.status).toBe(401)
  })
})

describe('login while the credentials change', () => {
  it('opens no session if the account is upgraded during the check', async () => {
    const { loginKey } = await createPasswordAccount()
    const before = sessionCount()
    clearRateLimits()
    const login = rawRequest('POST', '/auth/login', alice)
    // The password hash takes longer than this, so it is being checked now
    await Bun.sleep(15)
    sqlite.run('UPDATE users SET auth_scheme = 2, auth_hash = ?', [
      hashLoginKey(loginKey)
    ])
    expect((await login).status).toBe(409)
    expect(sessionCount()).toBe(before)
  })

  it('only stores a session for the current credentials', async () => {
    await createLoginKeyAccount()
    const { user_id, auth_hash } = sqlite
      .query<{ user_id: string; auth_hash: string }, []>('SELECT * FROM users')
      .get()!
    const session = (id: string) => ({
      sessionId: id,
      userId: user_id,
      jwtId: id,
      expiresAt: Date.now() + 1000,
      createdAt: Date.now()
    })
    const before = sessionCount()
    expect(createSession(session('a'), 'sha256$replaced')).toBe(false)
    expect(sessionCount()).toBe(before)
    expect(createSession(session('b'), auth_hash)).toBe(true)
    expect(sessionCount()).toBe(before + 1)
  })

  it('lets parallel first logins with an old hash all succeed', async () => {
    await createPasswordAccount()
    sqlite.run('UPDATE users SET auth_hash = ?', [
      await hash(alice.password, {
        algorithm: Algorithm.Argon2id,
        memoryCost: 8192,
        timeCost: 1
      })
    ])
    clearRateLimits()
    const responses = await Promise.all(
      [1, 2, 3].map(() => rawRequest('POST', '/auth/login', alice))
    )
    expect(responses.map((res) => res.status)).toEqual([200, 200, 200])
  })
})
