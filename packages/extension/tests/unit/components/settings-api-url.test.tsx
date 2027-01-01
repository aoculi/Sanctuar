import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import Settings from '@/components/parts/Settings'

vi.mock('@/components/hooks/providers/useSettingsProvider', () => {
  const value = { settings: {}, isLoading: false, updateSettings: vi.fn() }
  return { useSettings: () => value }
})
vi.mock('@/components/hooks/providers/useNavigationProvider', () => ({
  useNavigation: () => ({ settingsTab: null })
}))
vi.mock('@/components/hooks/providers/useAuthSessionProvider', () => ({
  useAuthSession: () => ({ isAuthenticated: false, session: {} })
}))
vi.mock('@/components/hooks/providers/useUnlockStateProvider', () => ({
  useUnlockState: () => ({ isLocked: false })
}))
vi.mock('@/components/hooks/useBookmarks', () => ({
  useBookmarks: () => ({ bookmarks: [] })
}))
vi.mock('@/components/hooks/useBookmarkImport', () => ({
  useBookmarkImport: () => ({ importFile: null, setImportFile: vi.fn() })
}))
vi.mock('@/components/hooks/useBookmarkExport', () => ({
  useBookmarkExport: () => ({})
}))

describe('API URL setting', () => {
  it('warns while the URL is plain HTTP to another machine', async () => {
    const user = userEvent.setup()
    render(<Settings />, { wrapper: ToastProvider })
    const input = await screen.findByDisplayValue('http://127.0.0.1:3500')
    expect(screen.queryByRole('alert')).toBeNull()

    await user.clear(input)
    await user.type(input, 'http://api.example.com')
    expect(screen.getByRole('alert')).toHaveTextContent('not encrypted')

    await user.clear(input)
    await user.type(input, 'https://api.example.com')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
