import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  AuthSessionProvider,
  useAuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { seedChromeStorage } from '../../helpers/chrome-storage'
import { makeSession } from '../../helpers/fixtures'

vi.mock('@/api/auth-api', () => ({
  fetchRefreshToken: vi.fn()
}))

import { fetchRefreshToken } from '@/api/auth-api'

function Probe() {
  const { isLoading, isAuthenticated, session } = useAuthSession()
  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="authenticated">{String(isAuthenticated)}</span>
      <span data-testid="user">{session.userId ?? ''}</span>
    </div>
  )
}

describe('AuthSessionProvider', () => {
  beforeEach(() => {
    vi.mocked(fetchRefreshToken).mockReset()
  })

  it('loads stored session without refresh when token is still fresh', async () => {
    const now = Date.now()
    const session = makeSession({
      createdAt: now - 30_000,
      expiresAt: now + 60 * 60 * 1000
    })
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: session })

    render(
      <AuthSessionProvider>
        <Probe />
      </AuthSessionProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(screen.getByTestId('user')).toHaveTextContent(session.userId!)
    expect(fetchRefreshToken).toHaveBeenCalledTimes(0)
  })

  it('refreshes expired token on mount', async () => {
    const session = makeSession({
      expiresAt: Date.now() - 1000,
      createdAt: Date.now() - 3_600_000
    })
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: session })
    vi.mocked(fetchRefreshToken).mockResolvedValue({
      token: 'refreshed-token',
      expires_at: Date.now() + 3_600_000,
      created_at: Date.now()
    })

    render(
      <AuthSessionProvider>
        <Probe />
      </AuthSessionProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    })
    expect(fetchRefreshToken).toHaveBeenCalledOnce()
  })
})
