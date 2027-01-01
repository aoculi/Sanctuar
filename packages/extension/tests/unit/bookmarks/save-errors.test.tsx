import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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

const renderApp = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>
  )

// The toaster keeps an empty alert region on the page, so look for the text
const findAlert = async (message: RegExp) =>
  expect((await screen.findByText(message)).closest('[role=alert]')).not.toBe(
    null
  )

describe('full page: failed saves', () => {
  beforeEach(() => {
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
    renderApp()
    save.mockRejectedValueOnce(error)

    await user.click(await screen.findByTitle('Delete'))
    await user.click(screen.getByRole('button', { name: 'Delete bookmark' }))

    await findAlert(message)
  })

  it('tells the user when a collection cannot be created', async () => {
    const user = userEvent.setup()
    renderApp()
    save.mockRejectedValueOnce(new VaultFullError())

    await user.click(await screen.findByText(/new collection|create collection|add collection/i))
    await user.keyboard('Recipes{Enter}')

    await findAlert(/vault is full/)
  })

  it('warns before the vault is full, and only then', async () => {
    const { unmount } = renderApp()
    await screen.findByText('a', { selector: 'a span' })
    expect(screen.queryByText(/% full/)).toBeNull()
    unmount()

    startFrom(
      manifest({ items: [bookmark('a', { note: 'x'.repeat(4_600_000) })] })
    )
    renderApp()
    await findAlert(/92% full/)
  })
})
