import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import BookmarksView from '@/components/parts/BookmarksView'
import type { Settings } from '@/lib/storage'
import { BOOKMARKLET_ERROR } from '@/lib/validation'

import { bookmark, collection, manifest, tag } from '../../helpers/manifest'
import {
  changeElsewhere,
  getManifest,
  save,
  startFrom,
  TestProviders
} from '../../helpers/manifest-provider'

vi.mock(
  '@/components/hooks/providers/useManifestProvider',
  async () =>
    (await import('../../helpers/manifest-provider')).manifestProviderMock
)

function View({
  tags = [],
  settings
}: {
  tags?: string[]
  settings?: Partial<Settings>
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>(tags)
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

const titles = () => screen.queryAllByRole('link').map((a) => a.textContent)
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const collectionOf = (id: string) =>
  getManifest().items.find((item) => item.id === id)?.collectionId

/** Enough of DataTransfer to carry data from dragstart to drop */
function dataTransfer() {
  const data = new Map<string, string>()
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    get types() {
      return [...data.keys()]
    }
  }
}

const dragOnto = (rowName: string, target: RegExp) => {
  const transfer = dataTransfer()
  const row = screen
    .getByRole('checkbox', { name: `Select ${rowName}` })
    .closest('[data-bookmark-row]')!
  const place = button(target).parentElement!
  fireEvent.dragStart(row, { dataTransfer: transfer })
  fireEvent.dragOver(place, { dataTransfer: transfer })
  fireEvent.drop(place, { dataTransfer: transfer })
}

describe('library actions', () => {
  beforeEach(() => {
    startFrom(
      manifest({
        tags: [tag('work')],
        collections: [collection('col', { name: 'Reading' })],
        items: [
          bookmark('one', { title: 'One', order: 1, created_at: 1 }),
          bookmark('two', { title: 'Two', order: 0, created_at: 2 }),
          bookmark('three', { title: 'Three', order: 2, created_at: 3 })
        ]
      })
    )
  })

  it('moves the selection to a collection in a single save', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(screen.getByRole('checkbox', { name: 'Select One' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Two' }))
    await user.click(button('Move'))

    const dialog = within(
      screen.getByRole('dialog', { name: 'Move 2 bookmarks' })
    )
    await user.click(dialog.getByRole('button', { name: /^Collection:/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Reading' }))
    await user.click(screen.getByRole('button', { name: 'Move' }))

    await screen.findByText('Moved 2 bookmarks to "Reading"')
    expect(save).toHaveBeenCalledOnce()
    expect([collectionOf('one'), collectionOf('two')]).toEqual(['col', 'col'])
    expect(collectionOf('three')).toBeUndefined()
    expect(screen.getByText('0 selected')).toBeInTheDocument()
  })

  it('moves a bookmark dropped on a collection', async () => {
    render(<View />)
    dragOnto('One', /^Reading/)
    await screen.findByText('Moved 1 bookmark to "Reading"')
    expect(collectionOf('one')).toBe('col')

    dragOnto('One', /^Uncategorized/)
    await screen.findByText('Moved 1 bookmark to Uncategorized')
    expect(collectionOf('one')).toBeUndefined()
  })

  it('moves every selected bookmark when one of them is dragged', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(screen.getByRole('checkbox', { name: 'Select One' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Three' }))
    dragOnto('Three', /^Reading/)
    await screen.findByText('Moved 2 bookmarks to "Reading"')
    expect(screen.getByText('0 selected')).toBeInTheDocument()

    // ...but only the dragged one when it is not part of the selection
    await user.click(screen.getByRole('checkbox', { name: 'Select One' }))
    dragOnto('Two', /^Reading/)
    await screen.findByText('Moved 1 bookmark to "Reading"')
  })

  it('sorts without changing the manual order, and remembers the choice', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<View />)
    const sortBy = (label: string) =>
      user.selectOptions(
        screen.getByRole('combobox', { name: 'Sort bookmarks' }),
        label
      )
    const first = () => titles()[0]
    expect(first()).toMatch(/^Two/)
    await sortBy('Newest first')
    expect(first()).toMatch(/^Three/)
    await sortBy('Title (A to Z)')
    expect(first()).toMatch(/^One/)
    expect(save).not.toHaveBeenCalled()
    unmount()

    render(<View />)
    await waitFor(() => expect(first()).toMatch(/^One/))
    await sortBy('Manual order')
    expect(first()).toMatch(/^Two/)
  })

  it('does not reorder by hand while another sort is active', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Sort bookmarks' }),
      'Title (A to Z)'
    )
    const rows = document.querySelectorAll('[data-bookmark-row]')
    const transfer = dataTransfer()
    fireEvent.dragStart(rows[0], { dataTransfer: transfer })
    fireEvent.drop(rows[2], { dataTransfer: transfer })
    expect(save).not.toHaveBeenCalled()
  })

  it('shows and announces a failed delete, and keeps the bookmark', async () => {
    const user = userEvent.setup()
    save.mockRejectedValueOnce(new Error('Server unreachable'))
    render(<View />)
    await user.click(button('Delete One'))
    await user.click(button('Delete bookmark'))

    const alert = await screen.findByText(
      'Failed to delete bookmark: Server unreachable'
    )
    expect(alert.closest('[role=alert]')).not.toBeNull()
    expect(titles()).toHaveLength(3)
  })

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Delete One'))
    expect(button('Cancel')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(save).not.toHaveBeenCalled()
  })

  it('deletes from the latest bookmarks, not those from when it asked', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Delete One'))
    act(() =>
      changeElsewhere({
        ...getManifest(),
        items: [...getManifest().items, bookmark('from the popup')]
      })
    )
    await user.click(button('Delete bookmark'))
    await screen.findByText('Bookmark deleted')
    // What is sent, before any merge
    expect(save.mock.lastCall![0].items.map((b) => b.id)).toEqual([
      'two',
      'three',
      'from the popup'
    ])
  })

  it('moves the focus to the next row after a delete', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Delete Two'))
    await user.click(button('Delete bookmark'))
    await screen.findByText('Bookmark deleted')
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /^One/ })).toHaveFocus()
    )
  })

  it('adds a bookmark, in the open collection', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button(/^Reading/))
    await user.click(button('Add bookmark'))
    const dialog = within(screen.getByRole('dialog', { name: 'Add Bookmark' }))
    await user.type(dialog.getByLabelText('Title'), 'New page')

    await user.type(dialog.getByLabelText('URL'), 'javascript:alert(1)')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(dialog.getByText(BOOKMARKLET_ERROR)).toBeInTheDocument()
    expect(dialog.getByLabelText('URL')).toHaveFocus()
    expect(save).not.toHaveBeenCalled()

    await user.clear(dialog.getByLabelText('URL'))
    await user.type(dialog.getByLabelText('URL'), 'https://new.test')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await screen.findByText('Bookmark saved')
    expect(getManifest().items.at(-1)).toMatchObject({
      title: 'New page',
      url: 'https://new.test',
      collectionId: 'col'
    })
  })

  it('asks before adding a page that is already saved', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Add bookmark'))
    await user.type(screen.getByLabelText('Title'), 'Again')
    await user.type(screen.getByLabelText('URL'), 'http://www.one.example/')
    await user.click(button('Save'))
    await screen.findByRole('dialog', { name: 'You already saved this page' })
    expect(save).not.toHaveBeenCalled()
  })
})

describe('editing a bookmark', () => {
  const hideBox = () => screen.getByRole('checkbox', { name: 'Hide from list' })

  it('hides a bookmark with "Hide from list"', async () => {
    startFrom(manifest({ items: [bookmark('a', { title: 'Page' })] }))
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Edit Page'))
    expect(hideBox()).not.toBeChecked()
    await user.click(hideBox())
    await user.click(button('Save'))
    await waitFor(() => expect(getManifest().items[0].hidden).toBe(true))
  })

  it('shows that a bookmark is hidden, and can reveal it', async () => {
    startFrom(
      manifest({ items: [bookmark('a', { title: 'Page', hidden: true })] })
    )
    const user = userEvent.setup()
    render(<View settings={{ showHiddenBookmarks: true }} />)
    await user.click(button('Edit Page'))
    expect(hideBox()).toBeChecked()
    await user.click(hideBox())
    await user.click(button('Save'))
    await waitFor(() => expect(getManifest().items[0].hidden).toBe(false))
  })
})

describe('library rows', () => {
  it('have no button inside the link, and every control has a name', () => {
    startFrom(manifest({ items: [bookmark('a', { title: 'Page' })] }))
    render(<View />)
    expect(document.querySelector('a button, button button')).toBeNull()
    for (const control of document.querySelectorAll('button, input, select')) {
      expect(control).toHaveAccessibleName()
    }
    for (const action of ['Add tags to', 'Pin', 'Edit', 'Delete']) {
      expect(button(`${action} Page`)).toBeInTheDocument()
    }
  })

  it('show an old bookmarklet without a broken link', () => {
    startFrom(
      manifest({
        items: [bookmark('b', { title: 'Old', url: 'javascript:alert(1)' })]
      })
    )
    render(<View />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Old')).toBeInTheDocument()
    expect(button('Edit Old')).toBeInTheDocument()
  })
})

describe('empty library', () => {
  it('offers to import or add when there is no bookmark', async () => {
    startFrom(manifest())
    const user = userEvent.setup()
    render(<View />)
    expect(screen.getByText('No bookmarks yet')).toBeInTheDocument()
    expect(button('Import bookmarks')).toBeInTheDocument()
    await user.click(button('Add a bookmark'))
    expect(screen.getByRole('dialog', { name: 'Add Bookmark' })).toBeVisible()
  })

  it('clears a search without results', async () => {
    startFrom(manifest({ items: [bookmark('a')], tags: [tag('work')] }))
    const user = userEvent.setup()
    render(<View tags={['work']} />)
    expect(screen.getByText('0 bookmarks found')).toBeInTheDocument()
    await user.click(button('Clear search'))
    expect(titles()).toHaveLength(1)
  })

  it('searches everywhere when the open collection has no result', async () => {
    startFrom(
      manifest({
        items: [bookmark('a', { title: 'Apple' })],
        collections: [collection('col', { name: 'Reading' })]
      })
    )
    const user = userEvent.setup()
    render(<View />)
    await user.click(button(/^Reading/))
    expect(screen.getByText('This collection is empty')).toBeInTheDocument()
    await user.type(
      screen.getByRole('combobox', { name: 'Search bookmarks or tags' }),
      'apple'
    )
    await user.click(button('Search all bookmarks'))
    expect(titles()).toHaveLength(1)
  })

  it('says so when every bookmark is hidden', () => {
    startFrom(manifest({ items: [bookmark('a', { hidden: true })] }))
    render(<View />)
    expect(
      screen.getByText('The only bookmark here is hidden')
    ).toBeInTheDocument()
  })

  it('ignores a tag filter for a tag that no longer exists', () => {
    startFrom(manifest({ items: [bookmark('a')] }))
    render(<View tags={['deleted']} />)
    expect(titles()).toHaveLength(1)
  })
})
