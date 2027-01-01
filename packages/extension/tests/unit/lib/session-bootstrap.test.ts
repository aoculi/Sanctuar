import { describe, expect, it, vi } from 'vitest'
import { bootstrapAuthSession } from '@/lib/sessionBootstrap'
import { makePinStore, makeSession } from '../../helpers/fixtures'

describe('bootstrapAuthSession', () => {
  const minRefreshIntervalMs = 2 * 60 * 1000
  const now = 1_700_000_000_000

  it('returns unauthenticated when storage is empty', async () => {
    const result = await bootstrapAuthSession({
      storedSession: null,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken: vi.fn(),
      getPinStore: vi.fn()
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
      fetchRefreshToken,
      getPinStore: vi.fn()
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
      fetchRefreshToken,
      getPinStore: vi.fn()
    })

    expect(fetchRefreshToken).toHaveBeenCalledOnce()
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.session.token).toBe('new-token')
    expect(result.persistSession?.token).toBe('new-token')
  })

  it('keeps session on 401 when PIN is configured (long offline)', async () => {
    const session = makeSession({
      expiresAt: now - 1000,
      createdAt: now - 3_600_000
    })
    const fetchRefreshToken = vi.fn().mockRejectedValue({ status: 401 })
    const getPinStore = vi.fn().mockResolvedValue(makePinStore())

    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken,
      getPinStore
    })

    expect(result.kind).toBe('ready')
    expect(result.isAuthenticated).toBe(true)
    expect(result.session.token).toBe(session.token)
    expect(getPinStore).toHaveBeenCalledWith(session.userId)
  })

  it('clears auth on 401 when no PIN is configured', async () => {
    const session = makeSession({
      expiresAt: now - 1000,
      createdAt: now - 3_600_000
    })

    const result = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs,
      fetchRefreshToken: vi.fn().mockRejectedValue({ status: 401 }),
      getPinStore: vi.fn().mockResolvedValue(null)
    })

    expect(result.kind).toBe('none')
    expect(result.isAuthenticated).toBe(false)
  })

  it.each(['session_revoked', 'session_expired', 'account_deleted'])(
    'clears auth on %s, even when PIN is configured',
    async (code) => {
      const result = await bootstrapAuthSession({
        storedSession: makeSession({ expiresAt: now - 1000 }),
        now,
        minRefreshIntervalMs,
        fetchRefreshToken: vi.fn().mockRejectedValue({ status: 401, code }),
        getPinStore: vi.fn().mockResolvedValue(makePinStore())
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
      fetchRefreshToken: vi.fn().mockRejectedValue({ status: -1 }),
      getPinStore: vi.fn()
    })

    expect(result.kind).toBe('ready')
    expect(result.isAuthenticated).toBe(true)
    expect(result.session.token).toBe(session.token)
  })
})
