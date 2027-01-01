import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DeleteWithUndoProvider,
  useDeleteWithUndo
} from '@/components/hooks/providers/useDeleteWithUndoProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import BookmarksView from '@/components/parts/BookmarksView'
import Toaster from '@/components/ui/Toaster'
import type { Settings } from '@/lib/storage'
import type { ManifestV1, TrashedBookmark } from '@/lib/types'

import { bookmark, collection, manifest, tag } from '../../helpers/manifest'
import {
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

const DAY = 24 * 60 * 60 * 1000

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

function DeleteButton() {
  const deleteWithUndo = useDeleteWithUndo()
  return <button onClick={() => deleteWithUndo(['one'])}>delete</button>
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const box = (name: string) => screen.getByRole('checkbox', { name })
const ids = (list: { id: string }[] = []) => list.map((entry) => entry.id)
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-trash-row]')].map(
    (row) => row.dataset.trashRow
  )

const one = bookmark('one', {
  title: 'One',
  order: 1,
  tags: ['work'],
  collectionId: 'col',
  pinned: true,
  note: 'a note'
})
const library = manifest({
  tags: [tag('work')],
  collections: [collection('col', { name: 'Reading' })],
  items: [
    one,
    bookmark('two', { title: 'Two', order: 0 }),
    bookmark('three', { title: 'Three', order: 2 })
  ]
})

describe('undo after deleting in the library', () => {
  beforeEach(() => startFrom(library))

  const deleteOne = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button('Delete One'))
    await user.click(button('Delete bookmark'))
  }

  it('moves one bookmark to the trash and back, unchanged', async () => {
    const user = userEvent.setup()
    render(<View />)
    await deleteOne(user)
    await screen.findByText('Bookmark deleted')
    expect(ids(getManifest().items)).toEqual(['two', 'three'])
    expect(getManifest().trash).toMatchObject([one])

    await user.click(button('Undo'))
    await screen.findByText('Bookmark restored')
    expect(screen.queryByText('Bookmark deleted')).toBeNull()
    expect(getManifest().items.find((b) => b.id === 'one')).toEqual(one)
    expect(getManifest()).not.toHaveProperty('trash')
  })

  it('undoes a bulk delete that emptied the library, in one save each', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(box('Select all bookmarks'))
    await user.click(button('Delete'))
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' })
    )
    await screen.findByText('3 bookmarks deleted')
    expect(getManifest().items).toEqual([])
    // The bar that started it is gone
    expect(screen.queryByText('0 selected')).toBeNull()

    await user.click(button('Undo'))
    await screen.findByText('3 bookmarks restored')
    expect(save).toHaveBeenCalledTimes(2)
    expect(getManifest().items).toEqual(library.items)
  })

  it('works with Ctrl+Z, but not while typing', async () => {
    const user = userEvent.setup()
    render(<View />)
    await deleteOne(user)
    await screen.findByText('Bookmark deleted')
    await user.click(screen.getByRole('combobox', { name: /search/i }))
    await user.keyboard('{Control>}z{/Control}')
    expect(save).toHaveBeenCalledTimes(1)

    act(() => (document.activeElement as HTMLElement).blur())
    await user.keyboard('{Control>}z{/Control}')
    await screen.findByText('Bookmark restored')
    await user.keyboard('{Control>}z{/Control}')
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('ignores Ctrl+Z behind a dialog', async () => {
    const user = userEvent.setup()
    render(<View />)
    await deleteOne(user)
    await screen.findByText('Bookmark deleted')
    await user.click(button('Delete Two'))
    await user.keyboard('{Control>}z{/Control}')
    expect(save).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])(
    'shows no bookmark after the vault locked, during the save: %s',
    async (duringSave) => {
      const user = userEvent.setup()
      const page = (isLocked: boolean) => (
        <ToastProvider>
          {!isLocked && (
            <DeleteWithUndoProvider>
              <DeleteButton />
            </DeleteWithUndoProvider>
          )}
          <Toaster />
        </ToastProvider>
      )
      let finish = () => {}
      if (duringSave) {
        save.mockReturnValueOnce(new Promise((done) => (finish = done)))
      }
      const { rerender } = render(page(false))
      await user.click(button('delete'))
      if (!duringSave) await screen.findByText('Bookmark deleted')
      await waitFor(() => expect(save).toHaveBeenCalled())
      rerender(page(true))
      await act(async () => finish())
      expect(getManifest().trash).toHaveLength(1)
      expect(screen.queryByText('Bookmark deleted')).toBeNull()
    }
  )

  it('replaces the error of a failed delete when the next one works', async () => {
    const user = userEvent.setup()
    save.mockRejectedValueOnce(new Error('Server unreachable'))
    render(<View />)
    await deleteOne(user)
    await screen.findByText(/^Failed to delete bookmark/)
    await deleteOne(user)
    await screen.findByText('Bookmark deleted')
    expect(screen.queryByText(/^Failed to delete/)).toBeNull()
  })

  it('offers to try again when the undo fails', async () => {
    const user = userEvent.setup()
    render(<View />)
    await deleteOne(user)
    save.mockRejectedValueOnce(new Error('Server unreachable'))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Undo failed: Server unreachable')
    await user.click(button('Try again'))
    await screen.findByText('Bookmark restored')
    expect(getManifest().items).toHaveLength(3)
  })
})

describe('the trash', () => {
  const now = Date.now()
  const trashed = (
    id: string,
    daysAgo: number,
    overrides: Partial<TrashedBookmark> = {}
  ): TrashedBookmark => ({
    ...bookmark(id, { title: id, ...overrides }),
    deleted_at: now - daysAgo * DAY
  })
  const full: ManifestV1 = {
    ...library,
    trash: [
      trashed('old', 20),
      trashed('new', 1, { tags: ['work', 'gone'], collectionId: 'gone' }),
      trashed('secret', 2, { hidden: true }),
      trashed('expired', 31)
    ]
  }
  beforeEach(() => startFrom(full))

  const open = async (settings?: Partial<Settings>) => {
    const user = userEvent.setup()
    render(<View settings={settings} />)
    await user.click(button(/^Trash/))
    return user
  }
  const dialog = () => within(screen.getByRole('dialog'))

  it('shows the last deleted first, without hidden or expired ones', async () => {
    await open()
    await waitFor(() => expect(rows()).toEqual(['new', 'old']))
    expect(button('Trash , 2 bookmarks')).toBeInTheDocument()
    expect(screen.getByText('Deleted yesterday, 29 days left')).toBeVisible()
    expect(screen.getByText(/stay here for 30 days/)).toBeVisible()
  })

  it('does not count its bookmarks in the library', () => {
    render(<View />)
    // Pinned ones are not in these counts
    expect(button('All Bookmarks , 2 bookmarks')).toBeInTheDocument()
    expect(screen.queryByText('old')).toBeNull()
  })

  it('shows hidden bookmarks while hidden ones are shown', async () => {
    await open({ showHiddenBookmarks: true })
    await waitFor(() => expect(rows()).toEqual(['new', 'secret', 'old']))
  })

  it('restores one, without the tag and collection that are gone', async () => {
    const user = await open()
    await user.click(button('Restore new'))
    await screen.findByText('Bookmark restored')
    const restored = getManifest().items.find((b) => b.id === 'new')!
    expect(restored.tags).toEqual(['work'])
    expect(restored).not.toHaveProperty('collectionId')
    expect(ids(getManifest().trash)).toEqual(['old', 'secret', 'expired'])
  })

  it('restores the selection in one save', async () => {
    const user = await open()
    await user.click(box('Select all deleted bookmarks'))
    await user.click(button('Restore'))
    await screen.findByText('2 bookmarks restored')
    expect(save).toHaveBeenCalledOnce()
    expect(screen.getByText('The trash is empty')).toBeVisible()
  })

  it('says so when a restored page was saved again', async () => {
    startFrom({
      ...full,
      items: [bookmark('copy', { url: 'https://old.example/' })]
    })
    const user = await open()
    await user.click(button('Restore old'))
    await screen.findByText(/so you now have it twice/)
  })

  it('does not tell that the other one is hidden', async () => {
    startFrom({
      ...full,
      items: [bookmark('copy', { url: 'https://old.example/', hidden: true })]
    })
    const user = await open()
    await user.click(button('Restore old'))
    await screen.findByText('Bookmark restored')
  })

  it('asks before deleting for good', async () => {
    const user = await open()
    await user.click(button('Delete old for good'))
    await user.click(dialog().getByRole('button', { name: 'Cancel' }))
    expect(save).not.toHaveBeenCalled()

    await user.click(button('Delete old for good'))
    await user.click(dialog().getByRole('button', { name: 'Delete for good' }))
    await screen.findByText('Bookmark deleted for good')
    expect(ids(getManifest().trash)).toEqual(['new', 'secret', 'expired'])
    await waitFor(() => expect(box('Select new')).toHaveFocus())
  })

  it('empties what is shown, and says that hidden ones stay', async () => {
    const user = await open()
    await user.click(button('Empty trash'))
    expect(dialog().getByText(/Hidden bookmarks are not part/)).toBeVisible()
    await user.click(dialog().getByRole('button', { name: 'Empty trash' }))
    await screen.findByText('2 bookmarks deleted for good')
    expect(ids(getManifest().trash)).toContain('secret')
    expect(ids(getManifest().items)).toEqual(ids(library.items))
  })

  it('can be searched, and then not emptied as a whole', async () => {
    const user = await open()
    await user.type(screen.getByRole('combobox', { name: /search/i }), 'old')
    await waitFor(() => expect(rows()).toEqual(['old']))
    expect(screen.queryByRole('button', { name: 'Empty trash' })).toBeNull()
  })

  it('does not offer the undo of a delete once the trash was used', async () => {
    const user = userEvent.setup()
    render(<View />)
    await user.click(button('Delete Two'))
    await user.click(button('Delete bookmark'))
    await screen.findByRole('button', { name: 'Undo' })
    await user.click(button(/^Trash/))
    await user.click(button('Delete Two for good'))
    await user.click(dialog().getByRole('button', { name: 'Delete for good' }))
    await screen.findByText('Bookmark deleted for good')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
