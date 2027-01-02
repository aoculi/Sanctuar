import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import {
  addBookmark,
  answer,
  collectionNamed,
  createAccount,
  createCollection,
  dialog,
  expectClosed,
  expectList,
  expectListed,
  expectMessage,
  expectNeverSent,
  expectOpen,
  fill,
  fillTags,
  onAnotherDevice,
  openCollection,
  openPage,
  press,
  row,
  select,
  titles,
  user
} from './support/steps'

let sam: Browser
let login: string
let library: Page
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
  library = await createAccount('library', { login })
})

/** Close the library and open it again */
async function reopen() {
  library.close()
  library = await openPage('library')
  await expectOpen(library)
}

const search = (text: string) =>
  fill(library.view, 'Search bookmarks or tags', text)

const sortBy = async (order: string) =>
  user.selectOptions(
    await library.view.findByLabelText('Sort bookmarks'),
    order
  )

describe('Adding a bookmark by hand', () => {
  it('saves everything that was filled in, and a new device shows it', async () => {
    await library.view.findByText('No bookmarks yet')
    await press(library.view, 'Add a bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Sourdough')
    await fill(form, 'URL', 'https://bread.example/sourdough')
    await press(form, 'Add a description')
    await fill(form, 'Description', 'Flour and water')
    await fill(form, 'Note', 'For Sunday')
    await fillTags(form, 'baking', 'weekend')
    await press(form, 'Save')
    await expectClosed()
    await expectMessage('Bookmark saved')
    await expectList(library, ['Sourdough'])

    const other = await onAnotherDevice({ login })
    await expectList(other, ['Sourdough'])
    const sourdough = await row(other, 'Sourdough')
    sourdough.getByText('bread.example')
    sourdough.getByText('baking')
    sourdough.getByText('weekend')
    await press(other.view, 'Edit Sourdough')
    const edit = await dialog('Edit Bookmark')
    expect(edit.getByLabelText('URL')).toHaveValue(
      'https://bread.example/sourdough'
    )
    expect(edit.getByLabelText('Note')).toHaveValue('For Sunday')
    edit.getByRole('button', { name: 'Flour and water' })
  })

  it('sends nothing readable to the server, and contacts no site', async () => {
    await addBookmark(library, {
      title: 'Sourdough',
      url: 'https://bread.example/'
    })
    await sam.settle()
    expect(sam.sent('PUT /vault/manifest').length).toBeGreaterThan(0)
    expectNeverSent('Sourdough', 'bread.example')
    await reopen()
    await expectList(library, ['Sourdough'])
    expect(sam.contacted).toEqual([])
  })

  it('refuses an address that is not one', async () => {
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Sourdough')
    await fill(form, 'URL', 'not an address')
    await press(form, 'Save')
    await form.findByText(
      'Please enter a valid URL, such as https://example.com'
    )
    await fill(form, 'URL', 'https://bread.example/')
    await press(form, 'Save')
    await expectClosed()
    await expectList(library, ['Sourdough'])
  })

  it('asks before saving the same page twice', async () => {
    await addBookmark(library, {
      title: 'Sourdough',
      url: 'https://bread.example/a'
    })
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Bread again')
    await fill(form, 'URL', 'http://www.bread.example/a/?utm_source=mail')
    await press(form, 'Save')
    const question = await dialog('You already saved this page')
    question.getByText(/It is in your bookmarks as "Sourdough"/)
    await press(question, 'Cancel')
    expect(titles(library)).toEqual(['Sourdough'])

    await press(await dialog('Add Bookmark'), 'Save')
    await press(await dialog('You already saved this page'), 'Save it again')
    await expectClosed()
    await expectListed(library, 'Sourdough', 'Bread again')
  })

  it('a double click on "Save" saves it once', async () => {
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Sourdough')
    await fill(form, 'URL', 'https://bread.example/')
    await user.dblClick(form.getByRole('button', { name: 'Save' }))
    await expectClosed()
    await sam.settle()
    expect(titles(library)).toEqual(['Sourdough'])
    const other = await onAnotherDevice({ login })
    await expectList(other, ['Sourdough'])
  })
})

describe('Changing a bookmark', () => {
  beforeEach(() =>
    addBookmark(library, { title: 'Sourdough', url: 'https://bread.example/' })
  )

  it('saves the new title, address and note', async () => {
    await press(library.view, 'Edit Sourdough')
    const form = await dialog('Edit Bookmark')
    await fill(form, 'Title', 'Rye bread')
    await fill(form, 'URL', 'https://rye.example/')
    await fill(form, 'Note', 'Darker')
    await press(form, 'Save')
    await expectClosed()
    await expectList(library, ['Rye bread'])

    await reopen()
    await (await row(library, 'Rye bread')).findByText('rye.example')
    await press(library.view, 'Edit Rye bread')
    expect((await dialog('Edit Bookmark')).getByLabelText('Note')).toHaveValue(
      'Darker'
    )
  })

  it('asks before throwing away what was typed', async () => {
    await press(library.view, 'Edit Sourdough')
    const form = await dialog('Edit Bookmark')
    await fill(form, 'Title', 'Rye bread')
    await press(form, 'Cancel')
    await press(await dialog('Discard your changes?'), 'Keep editing')
    expect((await dialog('Edit Bookmark')).getByLabelText('Title')).toHaveValue(
      'Rye bread'
    )

    await press(await dialog('Edit Bookmark'), 'Cancel')
    await answer('Discard your changes?', 'Discard')
    expect(titles(library)).toEqual(['Sourdough'])
    expect(sam.sent('PUT /vault/manifest')).toHaveLength(2)
  })

  it('keeps what was typed when the server cannot be reached', async () => {
    await press(library.view, 'Edit Sourdough')
    const form = await dialog('Edit Bookmark')
    await fill(form, 'Title', 'Rye bread')
    sam.trouble('PUT /vault/manifest', 'offline', Infinity)
    await press(form, 'Save')
    await expectMessage(
      /^The server did not answer, so this may or may not be saved/
    )
    expect(form.getByLabelText('Title')).toHaveValue('Rye bread')

    sam.repair()
    await press(form, 'Save')
    await expectClosed()
    await expectList(library, ['Rye bread'])
  })

  it('pins it above the others, and unpins it', async () => {
    await addBookmark(library, { title: 'Chess' })
    await press(library.view, 'Pin Sourdough')
    await library.view.findByRole('button', { name: /^Pinned ?1$/ })
    await expectList(library, ['Sourdough', 'Chess'])
    await reopen()
    await expectList(library, ['Sourdough', 'Chess'])

    await press(library.view, 'Unpin Sourdough')
    await waitFor(() =>
      expect(library.view.queryByRole('button', { name: /^Pinned/ })).toBeNull()
    )
    await expectListed(library, 'Sourdough', 'Chess')
  })

  it('adds and removes its tags', async () => {
    await press(library.view, 'Add tags to Sourdough')
    const tags = await dialog('Add Tags to Bookmark')
    await fill(tags, 'Search or create tag', 'baking')
    await user.keyboard('{Enter}')
    await (await row(library, 'Sourdough')).findByText('baking')
    await user.keyboard('{Escape}')
    await expectClosed()
    await reopen()
    await (await row(library, 'Sourdough')).findByText('baking')

    await press(library.view, 'Add tags to Sourdough')
    const again = await dialog('Add Tags to Bookmark')
    await user.click(
      await again.findByRole('button', { name: 'baking', pressed: true })
    )
    await user.keyboard('{Escape}')
    await expectClosed()
    const sourdough = await row(library, 'Sourdough')
    await waitFor(() => expect(sourdough.queryByText('baking')).toBeNull())
  })
})

describe('Moving bookmarks', () => {
  beforeEach(async () => {
    await addBookmark(library, { title: 'Sourdough' }, { title: 'Chess' })
    await createCollection(library, 'Kitchen')
  })

  it('by dragging one onto a collection', async () => {
    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()]
      }
    }
    const from = (
      await library.view.findByLabelText('Select Sourdough')
    ).closest('[data-bookmark-row]')!
    const to = library.view.getByRole('button', {
      name: collectionNamed('Kitchen', 0)
    }).parentElement!
    fireEvent.dragStart(from, { dataTransfer })
    fireEvent.dragOver(to, { dataTransfer })
    fireEvent.drop(to, { dataTransfer })
    await expectMessage('Moved 1 bookmark to "Kitchen"')
    await library.view.findByRole('button', {
      name: collectionNamed('Kitchen', 1)
    })

    await openCollection(library, 'Kitchen')
    await expectList(library, ['Sourdough'])
    await openCollection(library, 'Uncategorized')
    await expectList(library, ['Chess'])
  })

  it('several at once, with "Move"', async () => {
    await select(library, 'Sourdough', 'Chess')
    await library.view.findByText('2 selected')
    await press(library.view, 'Move')
    const move = await dialog('Move 2 bookmarks')
    await press(move, 'Collection: No collection')
    await user.click(
      await screen.findByRole('menuitemradio', { name: 'Kitchen' })
    )
    await press(move, 'Move')
    await expectClosed()

    const other = await onAnotherDevice({ login })
    await openCollection(other, 'Kitchen')
    await expectListed(other, 'Sourdough', 'Chess')
  })
})

describe('Working on several bookmarks at once', () => {
  beforeEach(() =>
    addBookmark(
      library,
      { title: 'Sourdough' },
      { title: 'Chess' },
      { title: 'Maps' }
    )
  )

  it('tags them', async () => {
    await select(library, 'Sourdough', 'Maps')
    await press(library.view, 'Add Tags')
    const tags = await dialog('Add Tags to 2 Bookmarks')
    await fill(tags, 'Search or create tag', 'weekend')
    await user.keyboard('{Enter}')
    await (await row(library, 'Maps')).findByText('weekend')
    await user.keyboard('{Escape}')
    await expectClosed()

    const other = await onAnotherDevice({ login })
    await (await row(other, 'Sourdough')).findByText('weekend')
    await (await row(other, 'Maps')).findByText('weekend')
    expect((await row(other, 'Chess')).queryByText('weekend')).toBeNull()
  })

  it('hides them, and shows them again with "Hidden"', async () => {
    await select(library, 'Sourdough', 'Maps')
    await press(library.view, 'Hide')
    await expectMessage('2 bookmarks hidden')
    await expectList(library, ['Chess'])
    await reopen()
    await expectList(library, ['Chess'])

    await user.click(await library.view.findByTitle('Show hidden items'))
    await expectListed(library, 'Sourdough', 'Chess', 'Maps')
    await select(library, 'Sourdough')
    await press(library.view, 'Show')
    await expectMessage('1 bookmark visible')
    await user.click(await library.view.findByTitle('Hide hidden items'))
    await waitFor(() =>
      expect(titles(library).sort()).toEqual(['Chess', 'Sourdough'])
    )
  })

  it('deletes everything that is shown', async () => {
    await user.click(await library.view.findByLabelText('Select all bookmarks'))
    await library.view.findByText('3 selected')
    await press(library.view, 'Delete')
    await answer('Delete 3 bookmarks?', 'Delete')
    await expectMessage('3 bookmarks deleted')
    await library.view.findByText('No bookmarks yet')
  })
})

describe('Finding a bookmark', () => {
  beforeEach(async () => {
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Sourdough')
    await fill(form, 'URL', 'https://bread.example/')
    await fill(form, 'Note', 'Ask grandmother')
    await fillTags(form, 'baking')
    await press(form, 'Save')
    await expectClosed()
    await addBookmark(library, { title: 'Chess' }, { title: 'Atlas' })
  })

  it('by words of its title, address or note', async () => {
    for (const words of ['sourd', 'bread.example', 'grandmother']) {
      await search(words)
      await library.view.findByText('1 bookmark found')
      await expectList(library, ['Sourdough'])
    }
    await search('nothing like it')
    await library.view.findByText('No bookmark matches your search')
    await press(library.view, 'Clear search')
    await expectListed(library, 'Sourdough', 'Chess', 'Atlas')
  })

  it('by its tag', async () => {
    await search('bak')
    await user.click(
      await library.view.findByRole('option', { name: 'baking' })
    )
    await expectList(library, ['Sourdough'])
    await press(library.view, 'Remove baking tag')
    await expectListed(library, 'Sourdough', 'Chess', 'Atlas')
  })

  it('by sorting the list, which stays sorted', async () => {
    await sortBy('Title (A to Z)')
    await expectList(library, ['Atlas', 'Chess', 'Sourdough'])
    await sortBy('Oldest first')
    await expectList(library, ['Sourdough', 'Chess', 'Atlas'])
    await reopen()
    await expectList(library, ['Sourdough', 'Chess', 'Atlas'])
    await sortBy('Newest first')
    await expectList(library, ['Atlas', 'Chess', 'Sourdough'])
  })

  it('opens it in a new tab', async () => {
    await user.click(library.view.getByRole('link', { name: /Sourdough/ }))
    expect(sam.opened).toEqual(['https://bread.example/'])
  })
})
