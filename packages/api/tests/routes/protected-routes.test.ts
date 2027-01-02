// Every route that needs a session, and how it refuses requests without one
import { beforeEach, describe, expect, it } from 'bun:test'
import { signIn, signUp } from '../helpers/accounts'
import { createTestApi } from '../helpers/api'
import { catchErrors } from '../helpers/console'
import { getJwtId, setSessionExpiry, signToken } from '../helpers/sessions'

const api = createTestApi()

const PUBLIC = [
  'GET /',
  'POST /auth/prelogin',
  'POST /auth/register',
  'POST /auth/login'
]
/** They accept a token that has expired: see refresh.test.ts and logout.test.ts */
const FOR_EXPIRED_TOKENS = ['POST /auth/refresh', 'POST /auth/logout']

// Read from the app, so that a new route is checked too
const routes = new Set(
  api.app.routes
    .filter(({ method }) => method !== 'ALL')
    .map(({ method, path }) => `${method} ${path}`)
    .filter((route) => !PUBLIC.includes(route))
)

let alice: Awaited<ReturnType<typeof signUp>>
beforeEach(async () => {
  api.reset()
  alice = await signUp(api)
})

/** Send it to each route, and expect this answer everywhere */
async function expectRefusal(
  authorization: string | undefined,
  answer: { error: string; code?: string },
  skipped: string[] = []
) {
  for (const route of routes) {
    if (skipped.includes(route)) continue
    const [method, pattern] = route.split(' ')
    const path = pattern
      .replace(/:version\{.*\}/, '1')
      .replace(':id', 'device-0123456789ab')
    const { status, body } = await api.request(method, path, {
      headers:
        authorization === undefined ? {} : { Authorization: authorization }
    })
    // An answer to HEAD has no body
    const expected = method === 'HEAD' ? '' : answer
    expect([route, status, body]).toEqual([route, 401, expected])
  }
}

describe('every route that needs a session', () => {
  it('is known', () => {
    expect(routes).toContain('GET /vault/keys')
    expect(routes).toContain('DELETE /pin/:id')
    expect(routes.size).toBeGreaterThanOrEqual(20)
  })

  const noToken = { error: 'Missing or invalid Authorization header' }
  const badToken = { error: 'Invalid or expired token', code: 'token_invalid' }

  it('refuses a request without a token', async () => {
    await expectRefusal(undefined, noToken)
  })

  it('refuses a token sent with another scheme than Bearer', async () => {
    await expectRefusal(`Basic ${alice.token}`, noToken)
    await expectRefusal(alice.token, noToken)
  })

  it('refuses a token that it did not sign', async () => {
    const errors = catchErrors()
    const { userId, token } = alice
    const forged = await signToken(userId, getJwtId(token), {
      secret: 'another secret, as long as the real one 0123456789abcdef'
    })
    for (const bad of [forged, 'not-a-token']) {
      await expectRefusal(`Bearer ${bad}`, badToken)
    }
    // Without the token
    expect(new Set(errors)).toEqual(
      new Set(['Token verification failed: Invalid or expired token'])
    )
  })

  it('asks to refresh a token that has expired', async () => {
    catchErrors()
    const { userId, token } = alice
    const expired = await signToken(userId, getJwtId(token), { expiresIn: -1 })
    await expectRefusal(`Bearer ${expired}`, badToken, FOR_EXPIRED_TOKENS)
  })

  it('refuses a session that was signed out', async () => {
    const other = await signIn(api, alice)
    await api.request('POST', '/auth/logout', { token: alice.token })
    await expectRefusal(`Bearer ${alice.token}`, {
      error: 'Session has been revoked',
      code: 'session_revoked'
    })
    const { status } = await api.request('GET', '/vault', { token: other })
    expect(status).toBe(200)
  })

  it('refuses a session that nobody used for too long', async () => {
    setSessionExpiry(api.sqlite, alice.token, Date.now() - 1000)
    await expectRefusal(`Bearer ${alice.token}`, {
      error: 'Session has expired',
      code: 'session_expired'
    })
  })
})
