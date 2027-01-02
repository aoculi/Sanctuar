import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const SAVED = 'https://private.example/page'
const saved = {
  id: 'b1',
  url: SAVED,
  title: 'Old title',
  note: '',
  picture: '',
  tags: [],
  created_at: 1,
  updated_at: 1
}
const mocks = vi.hoisted(() => ({
  selectedBookmark: null as string | null,
  toast: { clear: vi.fn(), error: vi.fn(), success: vi.fn() },
  capture: vi.fn(),
  download: vi.fn()
}))

vi.mock('@/components/parts/Header', () => ({ default: () => null }))
vi.mock('@/components/hooks/usePopupSize', () => ({ default: () => {} }))
vi.mock('@/components/hooks/providers/useNavigationProvider', () => ({
  useNavigation: () => ({ selectedBookmark: mocks.selectedBookmark })
}))
vi.mock('@/components/hooks/providers/useToastProvider', () => ({
  useToast: () => mocks.toast
}))
vi.mock('@/components/hooks/providers/useManifestProvider', () => ({
  useManifest: () => ({ isSaving: false, isLoading: false })
}))
vi.mock('@/components/hooks/providers/useSettingsProvider', () => ({
  useSettings: () => ({ settings: {}, isLoading: false })
}))
vi.mock('@/components/hooks/useBookmarks', () => ({
  useBookmarks: () => ({ bookmarks: [saved] })
}))
vi.mock('@/components/hooks/useCollections', () => ({
  useCollections: () => ({ collections: [] })
}))
vi.mock('@/lib/pageCapture', () => ({
  captureCurrentPage: mocks.capture,
  refreshBookmarkMetadata: mocks.download
}))
vi.mock('@/components/parts/Bookmarks/BookmarkForm', () => ({
  default: (props: {
    initialData: { title?: string }
    onRefreshMetadata?: () => void
  }) => (
    <>
      <p>{props.initialData.title}</p>
      {props.onRefreshMetadata && (
        <button onClick={props.onRefreshMetadata}>Refresh</button>
      )}
    </>
  )
}))

import { ConfirmProvider } from '@/components/hooks/providers/useConfirmProvider'
import Bookmark from '@/components/Screens/Bookmark'
import { SITE_ACCESS_REFUSED } from '@/lib/siteAccess'

const request = vi.fn()
const refresh = async () =>
  userEvent.click(await screen.findByRole('button', { name: 'Refresh' }))

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(chrome, { permissions: { request } })
  mocks.selectedBookmark = null
  const page = { ...saved, url: `${SAVED}?utm_source=x`, title: 'New title' }
  mocks.capture.mockResolvedValue({ ok: true, bookmark: page })
  mocks.download.mockResolvedValue({
    ok: true,
    title: 'Downloaded title',
    favicon: '',
    description: ''
  })
})

describe('refreshing a bookmark', () => {
  it('reads the open page, without a permission or a request', async () => {
    render(<Bookmark />, { wrapper: ConfirmProvider })
    await refresh()
    expect(await screen.findByText('New title')).toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
    expect(mocks.download).not.toHaveBeenCalled()
  })

  it('asks before it downloads another page', async () => {
    mocks.selectedBookmark = 'b1'
    request.mockResolvedValue(true)
    render(<Bookmark />, { wrapper: ConfirmProvider })
    await refresh()
    expect(await screen.findByText('Downloaded title')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith({ origins: ['<all_urls>'] })
    expect(mocks.download).toHaveBeenCalledWith(SAVED)
  })

  it('says what to do when the user refuses', async () => {
    mocks.selectedBookmark = 'b1'
    request.mockResolvedValue(false)
    render(<Bookmark />, { wrapper: ConfirmProvider })
    await refresh()
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(SITE_ACCESS_REFUSED)
    )
    expect(mocks.download).not.toHaveBeenCalled()
  })
})
