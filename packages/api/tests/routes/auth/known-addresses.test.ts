// The limit of sign-ins per login, and who is exempt from it
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime
} from 'bun:test'
import { Hono } from 'hono'
import { config } from '../../../src/config'
import { getJwtId, signExpiredAccessToken } from '../../helpers/auth'
import {
  newAccount,
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../../src/database/db', () => ({ db }))

const authRoutes = (await import('../../../src/routes/auth.routes')).default
const { clearRateLimits, getRateLimitStats } =
  await import('../../../src/middleware/rate-limit.middleware')
const userRoutes = (await import('../../../src/routes/user.routes')).default
const vaultRoutes = (await import('../../../src/routes/vault.routes')).default
const app = new Hono()
  .route('/auth', authRoutes)
  .route('/user', userRoutes)
  .route('/vault', vaultRoutes)

const HOME = '198.51.100.1'
/** Where the accounts were created, which makes it a known address */
const SIGN_UP = '198.51.100.9'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const perLogin = config.rateLimit.login.maxAttempts
const perAddress = config.rateLimit.auth.maxAttempts
const perSession = config.rateLimit.refresh.maxAttempts

/** Like Bun's server, which tells the address of each request */
const send = (
  address: string | null,
  path: string,
  body?: unknown,
  token?: string
) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    { requestIP: () => address && { address } }
  )

let now: number
const wait = (ms: number) => setSystemTime(new Date((now += ms)))

const alice = newAccount('alice@example.com')
const bob = newAccount('bob@example.com')
type Account = typeof alice

const signIn = (address: string | null, { login, auth_key }: Account) =>
  send(address, '/auth/login', { login, auth_key })
const guess = (address: string, { login }: Account) =>
  send(address, '/auth/login', { login, auth_key: randomLoginKey() })
const refresh = (address: string, token: string) =>
  send(address, '/auth/refresh', undefined, token)

async function getToken(address: string, account: Account): Promise<string> {
  const res = await signIn(address, account)
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}

/** Wrong passwords from many addresses, until the login has no attempts left */
async function attack(account: Account) {
  for (let i = 0; i < perLogin; i++) {
    const address = `203.0.113.${Math.floor(i / perAddress) + 1}`
    await guess(address, account)
  }
}

beforeEach(async () => {
  clearDatabase(sqlite)
  clearRateLimits()
  now = Date.now()
  wait(0)
  for (const account of [alice, bob]) {
    expect((await send(SIGN_UP, '/auth/register', account)).status).toBe(201)
  }
  // So that the sign-ups do not count
  wait(MINUTE)
})

afterEach(() => {
  setSystemTime()
  clearRateLimits()
})

describe('the limit per login', () => {
  it('is not reached from a few addresses', async () => {
    for (let i = 0; i < perLogin - 5; i++) {
      await guess(`203.0.113.${Math.floor(i / perAddress) + 1}`, alice)
    }
    expect((await signIn(HOME, alice)).status).toBe(200)
  })

  it('counts all addresses together', async () => {
    await attack(alice)
    const res = await signIn(HOME, alice)
    expect(res.status).toBe(429)
    expect(res.headers.get('X-RateLimit-Limit')).toBe(String(perLogin))
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)

    expect((await signIn(HOME, bob)).status).toBe(200)
    wait(MINUTE)
    expect((await signIn(HOME, alice)).status).toBe(200)
  })

  it('also counts a request with nothing but the login', async () => {
    for (let i = 0; i < perLogin; i++) {
      const address = `203.0.113.${Math.floor(i / perAddress) + 1}`
      const res = await send(address, '/auth/login', { login: alice.login })
      expect(res.status).toBe(400)
    }
    expect((await signIn(HOME, alice)).status).toBe(429)
  })

  it('does not count sign-ups', async () => {
    for (let i = 0; i < perLogin + 5; i++) {
      const address = `203.0.113.${Math.floor(i / perAddress) + 1}`
      expect((await send(address, '/auth/register', alice)).status).toBe(409)
    }
    expect(getRateLimitStats().loginLimits).toBe(0)
    expect((await signIn(HOME, alice)).status).toBe(200)
  })

  it('does not tell whether the account exists', async () => {
    const nobody = newAccount('nobody@example.com')
    await attack(alice)
    const real = await signIn(HOME, alice)
    wait(MINUTE)
    await attack(nobody)
    const none = await signIn('198.51.100.2', nobody)
    expect(none.status).toBe(real.status)
    expect(await none.json()).toEqual(await real.json())
  })
})

describe('an address that the owner uses', () => {
  it('can still sign in, with the limit per address', async () => {
    await getToken(HOME, alice)
    wait(MINUTE)
    await attack(alice)

    expect((await signIn(HOME, alice)).status).toBe(200)
    for (let i = 1; i < perAddress; i++) {
      expect((await guess(HOME, alice)).status).toBe(401)
    }
    const res = await signIn(HOME, alice)
    expect(res.status).toBe(429)
    expect(res.headers.get('X-RateLimit-Limit')).toBe(String(perAddress))
  })

  it('is also one where a token was refreshed', async () => {
    const token = await getToken(HOME, alice)
    expect((await refresh('198.51.100.2', token)).status).toBe(200)
    await attack(alice)
    expect((await signIn('198.51.100.2', alice)).status).toBe(200)
    expect((await signIn('198.51.100.3', alice)).status).toBe(429)
  })

  it('is also the one where the account was created', async () => {
    const carol = newAccount('carol@example.com')
    expect((await send(HOME, '/auth/register', carol)).status).toBe(201)
    await attack(carol)
    expect((await signIn(HOME, carol)).status).toBe(200)
    expect((await signIn('198.51.100.2', carol)).status).toBe(429)
  })

  it('is exempt for that account only', async () => {
    await getToken(HOME, alice)
    await attack(bob)
    expect((await signIn(HOME, bob)).status).toBe(429)
  })

  it('is not one with a wrong password, or a refused sign-up', async () => {
    expect((await guess(HOME, alice)).status).toBe(401)
    expect((await send(HOME, '/auth/register', alice)).status).toBe(409)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(429)
  })

  it('is a whole /64 for IPv6', async () => {
    await getToken('2001:db8:0:1::1', alice)
    await attack(alice)
    expect((await signIn('2001:db8:0:1::2', alice)).status).toBe(200)
    expect((await signIn('2001:db8:0:2::1', alice)).status).toBe(429)
  })

  it('is never an unknown one', async () => {
    expect((await signIn(null, alice)).status).toBe(200)
    await attack(alice)
    expect((await signIn(null, alice)).status).toBe(429)
  })

  it('is forgotten after 30 days without use', async () => {
    await getToken(HOME, alice)
    wait(30 * DAY - 1)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(200)

    wait(30 * DAY)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(429)
  })

  it('is forgotten with the account', async () => {
    const token = await getToken(HOME, alice)
    const { auth_key } = alice
    const res = await send(HOME, '/auth/delete', { auth_key }, token)
    expect(res.status).toBe(200)
    expect((await send(SIGN_UP, '/auth/register', alice)).status).toBe(201)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(429)
  })

  it('can send spaces around the login, as without the limit', async () => {
    await getToken(HOME, alice)
    await attack(alice)
    const login = ` ${alice.login} `
    expect((await signIn(HOME, { ...alice, login })).status).toBe(200)
  })

  const newPassword = () => ({
    auth_key: alice.auth_key,
    new_auth_key: randomLoginKey(),
    new_kdf_salt: newKdfSalt(),
    wrapped_mk: randomWrappedMk()
  })
  const vault = (version: number) => ({
    version,
    nonce: Buffer.alloc(24, version).toString('base64'),
    ciphertext: Buffer.alloc(64, version).toString('base64')
  })
  it.each([
    ['the password changes', '/auth/password', newPassword],
    [
      'the password and the vault key change',
      '/auth/rekey',
      (etag: string) => ({
        ...newPassword(),
        key_id: Buffer.alloc(16, 1).toString('base64'),
        previous_key_id: null,
        old_keys: 'AAAA',
        etag,
        manifest: vault(2)
      })
    ],
    [
      'all other devices are signed out',
      '/auth/sessions/end',
      () => ({ auth_key: alice.auth_key, all_others: true })
    ]
  ])('is forgotten when %s, except the current one', async (_n, path, body) => {
    const thief = await getToken('192.0.2.1', alice)
    await refresh('192.0.2.2', thief)
    const token = await getToken(HOME, alice)
    await send(HOME, '/user/wmk', { wrapped_mk: randomWrappedMk() }, token)
    const saved = await app.request('/vault/manifest', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(vault(1))
    })
    const { etag } = (await saved.json()) as { etag: string }
    expect((await send(HOME, path, body(etag), token)).status).toBe(200)

    wait(MINUTE)
    await attack(alice)
    expect((await guess('192.0.2.1', alice)).status).toBe(429)
    expect((await guess('192.0.2.2', alice)).status).toBe(429)
    expect((await guess(HOME, alice)).status).toBe(401)
  })

  it('gives way to newer ones', async () => {
    await getToken(HOME, alice)
    for (let i = 1; i <= config.knownAddresses.maxPerList; i++) {
      await getToken(`198.51.100.1${i}`, alice)
    }
    wait(MINUTE)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(429)
    expect((await signIn('198.51.100.11', alice)).status).toBe(200)
  })

  it('is not pushed out by refreshes with a stolen session', async () => {
    const token = await getToken(HOME, alice)
    for (let i = 1; i <= 20; i++) {
      expect((await refresh(`192.0.2.${i}`, token)).status).toBe(200)
    }
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(200)
    // And only the last few of those are exempt
    expect((await signIn('192.0.2.16', alice)).status).toBe(429)
    expect((await signIn('192.0.2.17', alice)).status).toBe(200)
  })

  it('stays one while it is used, without signing in again', async () => {
    let token = await getToken(HOME, alice)
    wait(20 * DAY)
    const res = await refresh(HOME, token)
    token = ((await res.json()) as { token: string }).token
    for (let i = 1; i <= 20; i++) await refresh(`192.0.2.${i}`, token)
    wait(20 * DAY)
    await attack(alice)
    expect((await signIn(HOME, alice)).status).toBe(200)
  })
})

describe('the limit of refreshes', () => {
  it('is per session, so that a stolen one cannot use up the others', async () => {
    const stolen = await getToken(HOME, alice)
    const other = await getToken(HOME, alice)
    for (let i = 0; i < perSession; i++) {
      expect((await refresh('203.0.113.1', stolen)).status).toBe(200)
    }
    const res = await refresh('203.0.113.1', stolen)
    expect(res.status).toBe(429)
    expect(res.headers.get('X-RateLimit-Limit')).toBe(String(perSession))
    // Neither with a token that has expired
    const { user_id } = (await (await signIn(HOME, alice)).json()) as {
      user_id: string
    }
    const expired = await signExpiredAccessToken(user_id, getJwtId(stolen))
    expect((await refresh('203.0.113.2', expired)).status).toBe(429)

    expect((await refresh(HOME, other)).status).toBe(200)
  })
})

it('removes entries that are over, though not at each request', async () => {
  await guess('203.0.113.1', alice)
  await guess('203.0.113.2', bob)
  expect(getRateLimitStats()).toMatchObject({ ipLimits: 2, loginLimits: 2 })
  wait(MINUTE)
  await guess('203.0.113.3', alice)
  expect(getRateLimitStats()).toMatchObject({ ipLimits: 1, loginLimits: 1 })
})
