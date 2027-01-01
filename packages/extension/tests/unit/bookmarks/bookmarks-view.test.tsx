import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import BookmarksView from '@/components/parts/BookmarksView'
import type { Settings } from '@/lib/storage'

import { bookmark, collection, manifest, tag } from '../../helpers/manifest'
import {
  getManifest,
  save,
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
const selectAll = () => screen.getByRole('checkbox', { name: 'Select all bookmarks' })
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

    const dialog = within(
      screen.getByRole('dialog', { name: 'Delete 2 bookmarks?' })
    )
    await user.click(dialog.getByRole('button', { name: 'Delete' }))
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

  it('"select all" leaves out pinned bookmarks while their section is closed', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(checkboxOf('apple juice'))
    await user.click(screen.getByRole('button', { name: /^Pinned/ }))
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument()

    await user.click(selectAll())
    await user.click(clickDelete())
    const dialog = within(
      screen.getByRole('dialog', { name: 'Delete 2 bookmarks?' })
    )
    await user.click(dialog.getByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(itemIds()).toEqual(['apple juice', 'apple secret'])
    )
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

describe('BookmarksView: reordering a filtered list', () => {
  const order = ['a1', 'b1', 'a2', 'b2', 'a3']

  const drag = (from: string, to: string) => {
    const wrapper = (title: string) => row(title).parentElement!
    fireEvent.dragStart(wrapper(from), {
      dataTransfer: { setData: () => {}, effectAllowed: '' }
    })
    // Rows are 0px high in happy-dom, so a drop always lands below the target
    fireEvent.drop(wrapper(to))
  }

  it.each([
    ['already ordered by hand', (i: number) => ({ order: i })],
    ['never ordered', (i: number) => ({ updated_at: 1000 - i })]
  ])('moves only the dragged bookmark, in a list %s', async (_, fields) => {
    startFrom(
      manifest({ items: order.map((id, i) => bookmark(id, fields(i))) })
    )
    const user = userEvent.setup()
    render(<View />)
    expect(shownTitles()).toEqual(order)

    // Matches the start of the URL (https://a1.example)
    await user.type(search(), '//a')
    expect(shownTitles()).toEqual(['a1', 'a2', 'a3'])

    drag('a3', 'a1')
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(shownTitles()).toEqual(['a1', 'a3', 'a2'])

    await user.clear(search())
    // The b's stay where they were, and the a's keep their new order
    expect(shownTitles()).toEqual(['a1', 'b1', 'a3', 'b2', 'a2'])
    const orders = getManifest().items.map((item) => item.order)
    expect(new Set(orders).size).toBe(order.length)
  })
})
