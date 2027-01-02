import { screen, render, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import CollectionHeader from '@/components/parts/CollectionHeader'
import BookmarksView from '@/components/parts/BookmarksView'
import Tags from '@/components/parts/Tags'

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

const ask = () =>
  screen.queryByRole('dialog', { name: 'Discard your changes?' })

const WAYS_OUT: [string, (user: UserEvent) => Promise<void>][] = [
  ['Escape', (user) => user.keyboard('{Escape}')],
  [
    'a click outside',
    async (user) => {
      // Radix listens from the next tick on
      await new Promise((resolve) => setTimeout(resolve, 10))
      await user.click(document.querySelector('[class*=overlay]')!)
    }
  ],
  [
    'Cancel',
    (user) => user.click(screen.getByRole('button', { name: 'Cancel' }))
  ]
]

const showLibrary = () =>
  render(
    <TestProviders>
      <BookmarksView
        searchQuery=''
        selectedTags={[]}
        onSearchChange={() => {}}
        onSelectedTagsChange={() => {}}
      />
    </TestProviders>
  )

beforeEach(() => {
  save.mockClear()
  startFrom(
    manifest({
      items: [bookmark('a', { title: 'Old title', url: 'about:blank' })],
      tags: [tag('news')],
      collections: [collection('one'), collection('two')]
    })
  )
})

describe.each(WAYS_OUT)('leaving a form with %s', (_, leave) => {
  it('closes a new bookmark at once when nothing was typed', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    showLibrary()
    await user.click(
      screen.getAllByRole('button', { name: /add bookmark/i })[0]!
    )
    await screen.findByRole('dialog', { name: 'Add Bookmark' })

    await leave(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('asks first when something was typed, and keeps it', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    showLibrary()
    await user.click(
      screen.getAllByRole('button', { name: /add bookmark/i })[0]!
    )
    await user.type(await screen.findByLabelText('Note'), 'a long note')

    await leave(user)
    await waitFor(() => expect(ask()).not.toBeNull())
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(ask()).toBeNull())
    expect(screen.getByLabelText('Note')).toHaveValue('a long note')

    await leave(user)
    await waitFor(() => expect(ask()).not.toBeNull())
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(save).not.toHaveBeenCalled()
  })

  it('asks for an edited bookmark and an edited tag', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { unmount } = showLibrary()
    await user.click(screen.getByTitle('Edit'))
    await user.type(await screen.findByLabelText('Title'), '!')
    await leave(user)
    await waitFor(() => expect(ask()).not.toBeNull())
    unmount()

    render(
      <TestProviders>
        <Tags />
      </TestProviders>
    )
    await user.click(screen.getByRole('button', { name: /^Edit tag/ }))
    await user.type(await screen.findByLabelText('Tag name'), '!')
    await leave(user)
    await waitFor(() => expect(ask()).not.toBeNull())
  })
})

describe('while a bookmark is being saved', () => {
  let finish = () => {}
  let fail = (_: Error) => {}

  async function startSaving() {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    showLibrary()
    await user.click(screen.getByTitle('Edit'))
    await user.type(await screen.findByLabelText('Title'), '!')
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve
          fail = reject
        })
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    return user
  }
  const askToLeave = () =>
    screen.queryByRole('dialog', { name: 'Close without waiting?' })

  it('is sent once, and keeps what was typed if it fails', async () => {
    const user = await startSaving()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(save).toHaveBeenCalledTimes(1)

    fail(new Error('No connection'))
    await screen.findByText(/No connection/)
    expect(screen.getByLabelText('Title')).toHaveValue('Old title!')
  })

  it('asks before leaving, until there is nothing left to wait for', async () => {
    const user = await startSaving()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(askToLeave()).not.toBeNull())
    finish()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(getManifest().items![0].title).toBe('Old title!')
  })

  it('can be left, and then closes nothing that was opened since', async () => {
    const user = await startSaving()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await user.click(screen.getByTitle('Edit'))
    await user.type(await screen.findByLabelText('Note'), 'more')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    finish()
    await waitFor(() => expect(getManifest().items![0].title).toMatch('!'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByLabelText('Note')).toHaveValue('more')
  })
})

describe('names of collections', () => {
  it('keeps a new name that could not be saved', async () => {
    const user = userEvent.setup()
    showLibrary()
    await user.click(screen.getByText('New collection'))
    save.mockRejectedValueOnce(new Error('No connection'))
    await user.type(screen.getByLabelText('Collection name'), 'Recipes{Enter}')
    await screen.findByText(/No connection/)
    expect(screen.getByLabelText('Collection name')).toHaveValue('Recipes')

    await user.type(screen.getByLabelText('Collection name'), '{Enter}')
    await waitFor(() =>
      expect(getManifest().collections?.map((c) => c.name)).toContain('Recipes')
    )
  })

  it('creates it once when leaving the field while it is being saved', async () => {
    const user = userEvent.setup()
    showLibrary()
    await user.click(screen.getByText('New collection'))
    let finish = () => {}
    save.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve))
    )
    await user.type(screen.getByLabelText('Collection name'), 'Recipes{Enter}')
    await user.click(document.body)
    finish()
    await waitFor(() =>
      expect(
        getManifest().collections?.filter((c) => c.name === 'Recipes')
      ).toHaveLength(1)
    )
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed rename, and only for its own collection', async () => {
    const user = userEvent.setup()
    const header = (id: string) => (
      <TestProviders>
        <CollectionHeader collectionId={id} />
      </TestProviders>
    )
    const { rerender } = render(header('one'))
    await user.click(screen.getByTitle('Rename'))
    save.mockRejectedValueOnce(new Error('No connection'))
    await user.clear(screen.getByLabelText('Collection name'))
    await user.type(screen.getByLabelText('Collection name'), 'New{Enter}')
    await screen.findByText(/No connection/)
    expect(screen.getByLabelText('Collection name')).toHaveValue('New')

    rerender(header('two'))
    expect(screen.queryByLabelText('Collection name')).toBeNull()
    expect(save).toHaveBeenCalledTimes(1)
  })
})
