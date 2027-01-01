import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import BookmarksView from '@/components/parts/BookmarksView'
import type { Settings } from '@/lib/storage'

import { bookmark, collection, manifest, tag } from '../../helpers/manifest'
import {
  getManifest,
  startFrom,
  TestProviders
} from '../../helpers/manifest-provider'

vi.mock('@/components/hooks/providers/useManifestProvider', async () =>
  (await import('../../helpers/manifest-provider')).manifestProviderMock
)

function View({ settings }: { settings?: Partial<Settings> }) {
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  return (
    <TestProviders settings={settings}>
      <BookmarksView
        searchQuery={searchQuery}
        selectedTags={selectedTags}
        onSearchChange={setSearchQuery}
        onSelectedTagsChange={setSelectedTags}
      />
    </TestProviders>
  )
}

const search = () => screen.getByPlaceholderText(/Search bookmarks|Add more/)
const selectAll = () => screen.getByRole('checkbox', { name: /^bookmarks?$/ })
const row = (title: string) =>
  screen.getByText(title, { selector: 'a span' }).closest('[class*=wrapper]')!
const checkboxOf = (title: string) =>
  row(title).querySelector<HTMLInputElement>('input[type=checkbox]')!
const clickDelete = () => screen.getAllByText('Delete')[0]
const itemIds = () => getManifest().items.map((item) => item.id)
const shownTitles = () =>
  [...document.querySelectorAll('a span')]
    .map((el) => el.textContent ?? '')
    .filter((text) => getManifest().items.some((item) => item.title === text))

beforeEach(() => {
  vi.stubGlobal('confirm', vi.fn(() => true))
})

describe('BookmarksView: selection', () => {
  beforeEach(() => {
    startFrom(
      manifest({
        tags: [tag('work', { pinned: true })],
        collections: [collection('col', { name: 'Collection' })],
        items: [
          bookmark('apple pie', { tags: ['work'] }),
          bookmark('apple juice', { pinned: true, collectionId: 'col' }),
          bookmark('apple secret', { hidden: true }),
          bookmark('banana', { tags: ['work'] })
        ]
      })
    )
  })

  it('"select all" then Delete only removes the rows the search shows', async () => {
    const user = userEvent.setup()
    render(<View />)

    await user.type(search(), 'apple')
    await user.click(selectAll())
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(clickDelete())

    expect(window.confirm).toHaveBeenCalledWith('Delete 2 bookmarks?')
    await waitFor(() => expect(itemIds()).toEqual(['apple secret', 'banana']))
  })

  it('"select all" follows the tag and hidden filters', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<View />)
    await user.click(selectAll())
    expect(screen.getByText('3 selected')).toBeInTheDocument()

    await user.click(screen.getAllByText('work')[0])
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    unmount()

    render(<View settings={{ showHiddenBookmarks: true }} />)
    await user.click(selectAll())
    expect(screen.getByText('4 selected')).toBeInTheDocument()
  })

  it('drops selected bookmarks when a filter hides them', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(checkboxOf('banana'))
    await user.click(checkboxOf('apple pie'))

    await user.type(search(), 'apple')
    expect(screen.getByText('1 selected')).toBeInTheDocument()

    // ...and does not silently select them again when the filter is removed
    await user.clear(search())
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(checkboxOf('apple pie').checked).toBe(true)
    expect(checkboxOf('banana').checked).toBe(false)
  })

  it('keeps tagging the same bookmarks when that hides them', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(screen.getAllByText('work')[0])
    await user.click(selectAll())
    await user.click(screen.getByText('Add Tags'))
    const dialog = within(screen.getByRole('dialog'))

    // Both have the tag, so this removes it and empties the filtered list
    await user.click(dialog.getByText('work'))
    await waitFor(() => expect(shownTitles()).toEqual([]))
    expect(dialog.getByText('Add Tags to 2 Bookmarks')).toBeInTheDocument()
  })

  it('clears the selection with "select all" only when every visible row is selected', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.type(search(), 'apple')
    await user.click(checkboxOf('apple pie'))
    await user.click(selectAll())
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(selectAll())
    expect(screen.getByText('0 selected')).toBeInTheDocument()
  })
})
