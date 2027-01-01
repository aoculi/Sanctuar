import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import App from '@/components/Screens/App'
import { createApiError } from '@/lib/api'
import { VaultFullError } from '@/lib/manifest'

import { bookmark, manifest } from '../../helpers/manifest'
import { save, startFrom } from '../../helpers/manifest-provider'

vi.mock('@/components/hooks/providers/useManifestProvider', async () => ({
  ...(await import('../../helpers/manifest-provider')).manifestProviderMock,
  ManifestProvider: ({ children }: any) => children
}))
vi.mock('@/components/hooks/providers/useAuthSessionProvider', () => ({
  AuthSessionProvider: ({ children }: any) => children,
  useAuthSession: () => ({
    session: { userId: 'u' },
    isAuthenticated: true,
    isLoading: false
  })
}))
vi.mock('@/components/hooks/providers/useUnlockStateProvider', () => ({
  UnlockStateProvider: ({ children }: any) => children,
  useUnlockState: () => ({
    isLocked: false,
    canUnlockWithPin: false,
    isLoading: false
  })
}))
vi.mock('@/components/hooks/useLockTimerReset', () => ({
  useLockTimerReset: () => {}
}))
vi.mock('@/components/parts/SmartHeader', () => ({ default: () => null }))

describe('full page: failed saves', () => {
  beforeEach(() => {
    vi.stubGlobal('confirm', () => true)
    // about:blank: happy-dom follows the row's link when a button in it is clicked
    startFrom(manifest({ items: [bookmark('a', { url: 'about:blank' })] }))
  })

  it.each([
    ['the vault is full', new VaultFullError(), /vault is full/],
    [
      'the server cannot be reached',
      createApiError(-1, 'Network connection failed'),
      /Network connection failed/
    ]
  ])('tells the user when %s', async (_, error, message) => {
    const user = userEvent.setup()
    render(<App />)
    save.mockRejectedValueOnce(error)

    await user.click(await screen.findByTitle('Delete'))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('tells the user when a collection cannot be created', async () => {
    const user = userEvent.setup()
    render(<App />)
    save.mockRejectedValueOnce(new VaultFullError())

    await user.click(await screen.findByText(/new collection|create collection|add collection/i))
    await user.keyboard('Recipes{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent(/vault is full/)
  })

  it('warns before the vault is full, and only then', async () => {
    const { unmount } = render(<App />)
    await screen.findByText('a', { selector: 'a span' })
    expect(screen.queryByRole('alert')).toBeNull()
    unmount()

    startFrom(
      manifest({ items: [bookmark('a', { note: 'x'.repeat(4_600_000) })] })
    )
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/92% full/)
  })
})
