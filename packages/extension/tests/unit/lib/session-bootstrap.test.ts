import { describe, expect, it, vi } from 'vitest'
import { bootstrapAuthSession } from '@/lib/sessionBootstrap'
import { makeSession } from '../../helpers/fixtures'

describe('bootstrapAuthSession', () => {
  const minRefreshIntervalMs = 2 * 60 * 1000
  const now = 1_700_000_000_000

  it('returns unauthenticated when storage is empty', async () => {
    const result = await bootstrapAuthSession({
      storedSession: null,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken: vi.fn()
    })
    expect(result.kind).toBe('none')
    expect(result.isAuthenticated).toBe(false)
  })

  it('keeps valid session without calling refresh', async () => {
    const session = makeSession({
      createdAt: now - 60_000,
      expiresAt: now + 3_600_000
    })
    const fetchRefreshToken = vi.fn()

    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken
    })

    expect(result.kind).toBe('ready')
    expect(result.isAuthenticated).toBe(true)
    expect(result.session.token).toBe(session.token)
    expect(fetchRefreshToken).not.toHaveBeenCalled()
  })

  it('refreshes when access token is expired', async () => {
    const session = makeSession({
      createdAt: now - 3_600_000,
      expiresAt: now - 1000
    })
    const fetchRefreshToken = vi.fn().mockResolvedValue({
      token: 'new-token',
      expires_at: now + 3_600_000
    })

    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken
    })

    expect(fetchRefreshToken).toHaveBeenCalledOnce()
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.session.token).toBe('new-token')
    expect(result.persistSession?.token).toBe('new-token')
  })

  it.each([
    ['gives no reason', { status: 401 }],
    // A server with another JWT secret
    ['refuses the token itself', { status: 401, code: 'token_invalid' }]
  ])('keeps the session if the server %s', async (_name, error) => {
    const session = makeSession({
      expiresAt: now - 1000,
      createdAt: now - 3_600_000
    })
    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken: vi.fn().mockRejectedValue(error)
    })

    expect(result).toEqual({ kind: 'ready', isAuthenticated: true, session })
  })

  it('does not wait for a server that did not know the session', async () => {
    const fetchRefreshToken = vi.fn()
    const result = await bootstrapAuthSession({
      storedSession: makeSession({ expiresAt: 1, unknownToServer: true }),
      now,
      minRefreshIntervalMs,
      fetchRefreshToken
    })
    expect(result.kind).toBe('ready')
    expect(fetchRefreshToken).not.toHaveBeenCalled()
  })

  it.each([undefined, null, '<html>', {}, { token: 'x' }])(
    'does not take %j for a new token',
    async (answer) => {
      const session = makeSession({ expiresAt: now - 1000 })
      const result = await bootstrapAuthSession({
        storedSession: session,
        now,
        minRefreshIntervalMs,
        fetchRefreshToken: vi.fn().mockResolvedValue(answer)
      })
      expect(result).toEqual({ kind: 'ready', isAuthenticated: true, session })
    }
  )

  it.each(['session_revoked', 'session_expired', 'account_deleted'])(
    'clears auth on %s',
    async (code) => {
      const result = await bootstrapAuthSession({
        storedSession: makeSession({ expiresAt: now - 1000 }),
        now,
        minRefreshIntervalMs,
        fetchRefreshToken: vi.fn().mockRejectedValue({ status: 401, code })
      })
      expect(result.kind).toBe('none')
    }
  )

  it('keeps session on network errors', async () => {
    const session = makeSession({
      expiresAt: now - 1000,
      createdAt: now - 3_600_000
    })

    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken: vi.fn().mockRejectedValue({ status: -1 })
    })

    expect(result.kind).toBe('ready')
    expect(result.isAuthenticated).toBe(true)
    expect(result.session.token).toBe(session.token)
  })
})
