import {
  cleanup,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import BookmarksView from '@/components/parts/BookmarksView'
import { UnconfirmedSaveError } from '@/lib/errors'
import type { Settings } from '@/lib/storage'

import { bookmark, collection, manifest } from '../../helpers/manifest'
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

function View({ settings }: { settings?: Partial<Settings> }) {
  const [searchQuery, setSearchQuery] = useState('')
  return (
    <TestProviders settings={settings}>
      <BookmarksView
        searchQuery={searchQuery}
        selectedTags={[]}
        onSearchChange={setSearchQuery}
        onSelectedTagsChange={() => {}}
      />
    </TestProviders>
  )
}

const START = manifest({
  collections: [
    collection('news', { name: 'News' }),
    collection('inner', { name: 'Inner', parentId: 'news' })
  ],
  items: [
    bookmark('a', { collectionId: 'news' }),
    bookmark('pinned', { collectionId: 'news', pinned: true }),
    bookmark('secret', { collectionId: 'news', hidden: true }),
    bookmark('deep', { collectionId: 'inner' })
  ]
})

const user = userEvent.setup()
const button = (name: string | RegExp) => screen.getByRole('button', { name })

async function askToDelete(
  name: string,
  from = START,
  settings?: Partial<Settings>
) {
  startFrom(from)
  render(<View settings={settings} />)
  await user.click(button(new RegExp(`^${name} ?,`)))
  await user.click(button('Delete collection'))
  return within(
    await screen.findByRole('dialog', {
      name: `Delete the "${name}" collection?`
    })
  )
}
const collections = () => getManifest().collections!.map((c) => c.id)
const trash = () => (getManifest().trash ?? []).map((t) => t.id).sort()
const placeOf = (id: string) =>
  getManifest().items.find((i) => i.id === id)?.collectionId

beforeEach(() => void save.mockClear())

describe('deleting a collection that has bookmarks', () => {
  it('can move them to the trash, in one save, and be undone in one', async () => {
    const dialog = await askToDelete('News')
    expect(dialog.getByText(/It has 2 bookmarks\./)).toBeInTheDocument()
    expect(dialog.getByText(/moves up one level/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Move to trash' }))

    await screen.findByText('Collection deleted, with 2 bookmarks')
    expect(save).toHaveBeenCalledTimes(1)
    expect(collections()).toEqual(['inner'])
    expect(trash()).toEqual(['a', 'pinned'])
    expect(placeOf('deep')).toBe('inner')
    // Never trashed without being shown, and the question says so
    expect(getManifest().items.map((i) => i.id)).toContain('secret')
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute('data-bookmarks-main')
    )

    await user.click(button('Undo'))
    await screen.findByText('Collection restored')
    expect(save).toHaveBeenCalledTimes(2)
    expect(collections().sort()).toEqual(['inner', 'news'])
    expect(trash()).toEqual([])
    for (const id of ['a', 'pinned', 'secret']) expect(placeOf(id)).toBe('news')
  })

  it('can keep them, and be undone with the keyboard', async () => {
    const dialog = await askToDelete('News')
    await user.click(dialog.getByRole('button', { name: 'Keep bookmarks' }))
    await screen.findByText('Collection deleted')
    expect(trash()).toEqual([])
    expect(getManifest().items).toHaveLength(4)
    expect(placeOf('a')).toBeUndefined()

    await user.keyboard('{Control>}z{/Control}')
    await screen.findByText('Collection restored')
    expect(placeOf('a')).toBe('news')
  })

  it('does nothing if it is cancelled', async () => {
    const dialog = await askToDelete('News')
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(save).not.toHaveBeenCalled()
  })

  it('stays open, and does not say that it failed, without an answer', async () => {
    save.mockRejectedValueOnce(new UnconfirmedSaveError())
    const dialog = await askToDelete('News')
    await user.click(dialog.getByRole('button', { name: 'Keep bookmarks' }))
    await screen.findByText(/may or may not be saved/)
    expect(screen.queryByText(/Failed/)).toBeNull()
    expect(button('Delete collection')).toBeInTheDocument()
  })
})

describe('hidden bookmarks', () => {
  const ONLY_HIDDEN = manifest({
    collections: [collection('news', { name: 'News' })],
    items: [bookmark('secret', { collectionId: 'news', hidden: true })]
  })

  it('asks the same as for an empty collection while they are not shown', async () => {
    const dialog = await askToDelete('News', ONLY_HIDDEN)
    const text = screen.getByRole('dialog').textContent
    expect(dialog.queryByRole('button', { name: 'Move to trash' })).toBeNull()
    await user.click(dialog.getByRole('button', { name: 'Delete collection' }))
    await screen.findByText('Collection deleted')
    expect(getManifest().items).toHaveLength(1)

    cleanup()
    await askToDelete('News', { ...ONLY_HIDDEN, items: [bookmark('x')] })
    expect(screen.getByRole('dialog').textContent).toBe(text)
  })

  it('are like the others while they are shown', async () => {
    const dialog = await askToDelete('News', START, {
      showHiddenBookmarks: true
    })
    expect(dialog.getByText(/It has 3 bookmarks\./)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Move to trash' }))
    await screen.findByText('Collection deleted, with 3 bookmarks')
    expect(trash()).toEqual(['a', 'pinned', 'secret'])
  })
})
