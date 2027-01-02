import { waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import {
  addBookmark,
  answer,
  choose,
  collectionNamed,
  createAccount,
  createCollection,
  dialog,
  dragCollection,
  expectClosed,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  fill,
  fillTags,
  onAnotherDevice,
  openCollection,
  openPage,
  press,
  row,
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

const addIn = async (collection: string, title: string) => {
  await openCollection(library, collection)
  await addBookmark(library, { title })
}

const expectNoCollection = (page: Page, name: string) =>
  waitFor(() =>
    expect(
      page.view.queryByRole('button', { name: collectionNamed(name) })
    ).toBeNull()
  )

describe('Collections', () => {
  beforeEach(async () => {
    await createCollection(library, 'Kitchen')
  })

  it('a new bookmark goes into the one that is open', async () => {
    await addBookmark(library, { title: 'Chess' })
    await openCollection(library, 'Kitchen')
    await library.view.findByText('This collection is empty')
    await addBookmark(library, { title: 'Sourdough' })

    const other = await onAnotherDevice({ login })
    await expectListed(other, 'Sourdough', 'Chess')
    await openCollection(other, 'Kitchen')
    await expectList(other, ['Sourdough'])
    await openCollection(other, 'Uncategorized')
    await expectList(other, ['Chess'])
  })

  it('can be renamed, but not like another one', async () => {
    await createCollection(library, 'Garden')
    await openCollection(library, 'Garden')
    await press(library.view, 'Rename Garden')
    await fill(library.view, 'Collection name', 'Kitchen')
    await user.keyboard('{Enter}')
    await expectMessage(
      /A collection with this name already exists at this level/
    )

    await user.keyboard('{Escape}')
    await press(library.view, 'Rename Garden')
    await fill(library.view, 'Collection name', 'Plants')
    await user.keyboard('{Enter}')
    await library.view.findByRole('button', {
      name: collectionNamed('Plants', 0)
    })
    await expectNoCollection(library, 'Garden')

    const other = await onAnotherDevice({ login })
    await other.view.findByRole('button', {
      name: collectionNamed('Plants', 0)
    })
  })

  it('can be dragged to another place, and into another one', async () => {
    await createCollection(library, 'Garden')
    await createCollection(library, 'Travel')
    await createCollection(library, 'Work')
    const names = (page: Page) =>
      page.view
        .getAllByRole('button', {
          name: /^(Kitchen|Garden|Travel|Work) ?, \d+ bookmarks?$/
        })
        .map((button) => button.textContent?.split(',')[0].trim())
    const expectOrder = (page: Page, ...wanted: string[]) =>
      waitFor(() => expect(names(page)).toEqual(wanted))
    // New ones come first
    await expectOrder(library, 'Work', 'Travel', 'Garden', 'Kitchen')

    await dragCollection(library, 'Work', 'above', 'Garden')
    await expectOrder(library, 'Travel', 'Work', 'Garden', 'Kitchen')
    await dragCollection(library, 'Travel', 'below', 'Work')
    await expectOrder(library, 'Work', 'Travel', 'Garden', 'Kitchen')
    await dragCollection(library, 'Kitchen', 'above', 'Travel')
    await expectOrder(library, 'Work', 'Kitchen', 'Travel', 'Garden')
    await dragCollection(library, 'Garden', 'into', 'Work')
    await expectOrder(library, 'Work', 'Garden', 'Kitchen', 'Travel')
    await dragCollection(library, 'Work', 'into', 'Garden')
    await expectMessage('Cannot move a collection into its own descendant')

    const other = await onAnotherDevice({ login })
    await expectOrder(other, 'Work', 'Garden', 'Kitchen', 'Travel')
  })

  it('can have an icon', async () => {
    await openCollection(library, 'Kitchen')
    const icon = (page: Page) =>
      page.view.getByRole('button', { name: collectionNamed('Kitchen', 0) })
        .firstElementChild!.innerHTML
    const before = icon(library)
    await press(library.view, 'Change icon')
    await user.click((await dialog('Select Icon')).getAllByRole('button')[3])
    await waitFor(() => expect(icon(library)).not.toBe(before))

    const other = await onAnotherDevice({ login })
    await other.view.findByRole('button', {
      name: collectionNamed('Kitchen', 0)
    })
    expect(icon(other)).toBe(icon(library))
  })

  it('can be deleted without its bookmarks', async () => {
    await addIn('Kitchen', 'Sourdough')
    await press(library.view, 'Delete collection')
    await answer('Delete the "Kitchen" collection?', 'Keep bookmarks')
    await expectMessage('Collection deleted')
    await expectNoCollection(library, 'Kitchen')
    await openCollection(library, 'All Bookmarks')
    await expectList(library, ['Sourdough'])
  })

  it('can be deleted with its bookmarks, and "Undo" brings both back', async () => {
    await addIn('Kitchen', 'Sourdough')
    await press(library.view, 'Delete collection')
    await answer('Delete the "Kitchen" collection?', 'Move to trash')
    await expectMessage('Collection deleted, with 1 bookmark')
    await library.view.findByRole('button', {
      name: collectionNamed('Trash', 1)
    })

    await press(library.view, 'Undo')
    await expectMessage('Collection restored')
    await openCollection(library, 'Kitchen')
    await expectList(library, ['Sourdough'])
    library.close()
    const other = await onAnotherDevice({ login })
    await other.view.findByRole('button', {
      name: collectionNamed('Kitchen', 1)
    })
  })

  it('opens all pages of one in new tabs, and asks first when they are many', async () => {
    await openCollection(library, 'Kitchen')
    const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six']
    await addBookmark(library, ...names.slice(0, 5).map((title) => ({ title })))
    await press(library.view, 'Open all bookmarks of Kitchen')
    await waitFor(() => expect(sam.opened).toHaveLength(5))
    expect(sam.opened).toContain('https://one.example/')

    sam.opened = []
    await addBookmark(library, { title: 'Six' })
    await press(library.view, 'Open all bookmarks of Kitchen')
    await answer('Open 6 tabs?', 'Cancel')
    expect(sam.opened).toEqual([])
    await press(library.view, 'Open all bookmarks of Kitchen')
    await answer('Open 6 tabs?', 'Open 6 tabs')
    await waitFor(() => expect(sam.opened).toHaveLength(6))
  })
})

describe('Tags', () => {
  beforeEach(async () => {
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Sourdough')
    await fill(form, 'URL', 'https://bread.example/')
    await fillTags(form, 'baking')
    await press(form, 'Save')
    await expectClosed()
    await addBookmark(library, { title: 'Chess' })
  })

  const openTags = async () => {
    await choose(library, 'Tags')
    await library.view.findByRole('heading', { name: 'Tags' })
  }

  it('are created on their page, but not twice', async () => {
    await openTags()
    await fill(library.view, 'Search or create tag', 'games')
    await press(library.view, 'Create "games"')
    await library.view.findByRole('button', { name: /^games ?0 bookmarks$/ })
    await fill(library.view, 'Search or create tag', 'Baking')
    await user.keyboard('{Enter}')
    await library.view.findByRole('button', { name: /^baking ?1 bookmark$/ })
    expect(library.view.queryByRole('button', { name: /^Baking/ })).toBeNull()
  })

  it('open their bookmarks', async () => {
    await openTags()
    await press(library.view, /^baking ?1 bookmark$/)
    await expectList(library, ['Sourdough'])
  })

  it('can be renamed, in every bookmark', async () => {
    await openTags()
    await press(library.view, 'Edit tag baking')
    const edit = await dialog('Edit Tag')
    await fill(edit, 'Tag name', 'bread')
    await press(edit, 'Select color #ffadad')
    await press(edit, 'Save')
    await library.view.findByRole('button', { name: /^bread ?1 bookmark$/ })

    const other = await onAnotherDevice({ login })
    const sourdough = await row(other, 'Sourdough')
    await sourdough.findByText('bread')
    expect(sourdough.queryByText('baking')).toBeNull()
    await choose(other, 'Tags')
    await press(other.view, 'Edit tag bread')
    const color = (await dialog('Edit Tag')).getByRole('button', {
      name: 'Select color #ffadad'
    })
    expect(color.className).toMatch(/selected/)
  })

  it('can be deleted, and the bookmarks stay', async () => {
    await openTags()
    await press(library.view, 'Delete tag baking')
    await answer('Delete tag "baking"?', 'Delete tag')
    await waitFor(() =>
      expect(library.view.queryByRole('button', { name: /^baking/ })).toBeNull()
    )
    await choose(library, 'Bookmarks')
    await expectListed(library, 'Sourdough', 'Chess')
    expect((await row(library, 'Sourdough')).queryByText('baking')).toBeNull()
  })

  it('can be pinned above the list, to filter with one click', async () => {
    await press(library.view, 'Manage tags')
    await press(await dialog('Manage Tags'), 'Pin tag baking')
    await user.keyboard('{Escape}')
    await expectClosed()
    library.close()
    library = await openPage('library')
    await expectOpen(library)
    const pinned = await library.view.findByRole('button', {
      name: 'baking',
      pressed: false
    })
    await user.click(pinned)
    await expectList(library, ['Sourdough'])
    await library.view.findByText('1 bookmark found')
  })
})
