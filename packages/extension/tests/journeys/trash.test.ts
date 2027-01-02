import { beforeEach, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import {
  addBookmark,
  answer,
  collectionNamed,
  createAccount,
  createCollection,
  DAY,
  deleteBookmark,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  onAnotherDevice,
  openCollection,
  openPage,
  press,
  row,
  select,
  unlock,
  user,
  wait
} from './support/steps'

let sam: Browser
let login: string
let library: Page
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
  library = await createAccount('library', { login })
  await createCollection(library, 'Kitchen')
  await openCollection(library, 'Kitchen')
  await addBookmark(library, { title: 'Sourdough' })
  await openCollection(library, 'All Bookmarks')
  await addBookmark(library, { title: 'Chess' }, { title: 'Maps' })
})

const openTrash = async (page = library) => {
  await openCollection(page, 'Trash')
  await page.view.findByRole('heading', { name: 'Trash' })
}

const inTrash = (bookmarks: number, page = library) =>
  page.view.findByRole('button', { name: collectionNamed('Trash', bookmarks) })

it('"Undo" brings a deleted bookmark back to its place, with a click or Ctrl+Z', async () => {
  await deleteBookmark(library, 'Sourdough')
  await inTrash(1)
  await press(library.view, 'Undo')
  await expectMessage('Bookmark restored')
  await inTrash(0)
  await openCollection(library, 'Kitchen')
  await expectList(library, ['Sourdough'])

  await deleteBookmark(library, 'Sourdough')
  await inTrash(1)
  await user.keyboard('{Control>}z{/Control}')
  await expectList(library, ['Sourdough'])
  await inTrash(0)
})

it('a bookmark can be restored from the trash, on another device', async () => {
  await deleteBookmark(library, 'Sourdough')
  const other = await onAnotherDevice({ login })
  await openTrash(other)
  ;(await row(other, 'Sourdough')).getByText(/30 days left$/)
  await press(other.view, 'Restore Sourdough')
  await expectMessage('Bookmark restored')
  await other.view.findByText('The trash is empty')
  await openCollection(other, 'Kitchen')
  await expectList(other, ['Sourdough'])
})

it('several can be restored at once', async () => {
  await deleteBookmark(library, 'Sourdough')
  await deleteBookmark(library, 'Chess')
  await openTrash()
  await select(library, 'Sourdough', 'Chess')
  await press(library.view, 'Restore')
  await expectMessage('2 bookmarks restored')
  await openCollection(library, 'All Bookmarks')
  await expectListed(library, 'Sourdough', 'Chess', 'Maps')
})

it('deleting for good asks first, and there is no way back', async () => {
  await deleteBookmark(library, 'Sourdough')
  await deleteBookmark(library, 'Chess')
  await openTrash()
  await press(library.view, 'Delete Chess for good')
  await answer('Delete this bookmark for good?', 'Cancel')
  await expectListed(library, 'Chess', 'Sourdough')
  await press(library.view, 'Delete Chess for good')
  await answer('Delete this bookmark for good?', 'Delete for good')
  await expectMessage('Bookmark deleted for good')
  await expectList(library, ['Sourdough'])

  await press(library.view, 'Empty trash')
  await answer('Empty the trash?', 'Empty trash')
  await library.view.findByText('The trash is empty')
  await inTrash(0)

  const other = await onAnotherDevice({ login })
  await expectList(other, ['Maps'])
  await inTrash(0, other)
})

it('empties itself after 30 days', async () => {
  await deleteBookmark(library, 'Sourdough')
  library.close()
  await wait(29 * DAY)
  library = await openPage('library')
  await unlock(library)
  await expectOpen(library)
  await openTrash()
  ;(await row(library, 'Sourdough')).getByText(/1 day left$/)
  library.close()
  await wait(2 * DAY)
  library = await openPage('library')
  await unlock(library)
  await openTrash()
  await library.view.findByText('The trash is empty')
})

it('keeps the bookmark when it cannot be deleted', async () => {
  sam.trouble('PUT /vault/manifest', 'offline', Infinity)
  await press(library.view, 'Delete Chess')
  await answer('Delete this bookmark?', 'Delete bookmark')
  await expectMessage(
    /^The server did not answer, so this may or may not be saved/
  )
  sam.repair()
  const other = await onAnotherDevice({ login })
  await expectListed(other, 'Chess')
  await inTrash(0, other)
})
