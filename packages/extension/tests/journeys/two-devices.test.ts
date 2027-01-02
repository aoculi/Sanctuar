import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import { server } from './support/server'
import {
  addBookmark,
  answer,
  collectionNamed,
  createAccount,
  deleteBookmark,
  dialog,
  expectClosed,
  expectListed,
  expectMessage,
  expectOpen,
  fill,
  fillTags,
  onAnotherDevice,
  openPage,
  press,
  row,
  switchTo,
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
  await addBookmark(library, { title: 'Sourdough' }, { title: 'Chess' })
})

async function edit(page: Page, title: string, label: string, text: string) {
  await press(page.view, `Edit ${title}`)
  const form = await dialog('Edit Bookmark')
  await fill(form, label, text)
  await press(form, 'Save')
  await expectClosed()
}

/** What the server has, as a new device shows it */
async function expectOnServer(...wanted: string[]) {
  const page = await onAnotherDevice({ login })
  await waitFor(() => expect(titles(page).sort()).toEqual(wanted.sort()))
  return page
}

const versionsOnServer = () =>
  server.rows(
    'SELECT manifests.version FROM manifests JOIN vaults USING (vault_id) JOIN users USING (user_id) WHERE login = ?',
    login
  )

describe('Two devices that change bookmarks at the same time', () => {
  it('keep what both added', async () => {
    const laptop = await onAnotherDevice({ login })
    await addBookmark(laptop, { title: 'Maps' })
    await switchTo(sam)
    expect(titles(library)).not.toContain('Maps')
    await addBookmark(library, { title: 'News' })
    await expectListed(library, 'Sourdough', 'Chess', 'Maps', 'News')
    await expectOnServer('Sourdough', 'Chess', 'Maps', 'News')
  })

  it('keep what both changed in the same bookmark', async () => {
    const laptop = await onAnotherDevice({ login })
    await edit(laptop, 'Chess', 'Title', 'Chess club')
    await switchTo(sam)
    await edit(library, 'Chess', 'Note', 'On Fridays')
    const page = await expectOnServer('Sourdough', 'Chess club')
    await press(page.view, 'Edit Chess club')
    expect((await dialog('Edit Bookmark')).getByLabelText('Note')).toHaveValue(
      'On Fridays'
    )
  })

  it('a bookmark deleted on one goes away on the other, unless it was edited there', async () => {
    const laptop = await onAnotherDevice({ login })
    await deleteBookmark(laptop, 'Chess')
    await deleteBookmark(laptop, 'Sourdough')
    await switchTo(sam)
    await edit(library, 'Chess', 'Note', 'On Fridays')
    await waitFor(() => expect(titles(library)).toEqual(['Chess']))
    await library.view.findByRole('button', {
      name: collectionNamed('Trash', 1)
    })
    await expectOnServer('Chess')
  })

  it('see the changes of the other after unlocking', async () => {
    const laptop = await onAnotherDevice({ login })
    await addBookmark(laptop, { title: 'Maps' })
    await switchTo(sam)
    library.close()
    await sam.restart()
    library = await openPage('library')
    await fill(library.view, 'Password', 'copper violin marsh')
    await press(library.view, 'Unlock')
    await expectListed(library, 'Maps')
  })

  it('two open pages of one browser show the same', async () => {
    const popup = await openPage('popup')
    await expectOpen(popup)
    await fill(popup.view, 'Title', 'Maps')
    await fill(popup.view, 'URL', 'https://maps.example/')
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    await expectListed(library, 'Maps')
  })
})

describe('When the answer to a save is lost', () => {
  it('the bookmark is saved once, and nothing is asked', async () => {
    sam.trouble('PUT /vault/manifest', 'lost')
    await addBookmark(library, { title: 'Maps' })
    await expectMessage('Bookmark saved')
    await expectOnServer('Sourdough', 'Chess', 'Maps')
  })

  it('and then the connection too, trying again does not save it twice', async () => {
    await press(library.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', 'Maps')
    await fill(form, 'URL', 'https://maps.example/')
    sam.trouble('PUT /vault/manifest', 'lost')
    sam.trouble('GET /vault/manifest', 'offline', Infinity)
    await press(form, 'Save')
    await expectMessage(
      /^The server did not answer, so this may or may not be saved/
    )
    sam.repair()
    await press(form, 'Save')
    await waitFor(() => expect(titles(library)).toContain('Maps'))
    await expectOnServer('Sourdough', 'Chess', 'Maps')
  })
})

describe('Offline', () => {
  it('bookmarks can be read and searched, and saved again when back online', async () => {
    sam.setOnline(false)
    await library.view.findByText(/^You are offline\./)
    library.close()
    library = await openPage('library')
    await expectListed(library, 'Sourdough', 'Chess')
    await fill(library.view, 'Search bookmarks or tags', 'chess')
    await waitFor(() => expect(titles(library)).toEqual(['Chess']))
    await press(library.view, 'Delete Chess')
    await answer('Delete this bookmark?', 'Delete bookmark')
    await expectMessage(
      /^The server did not answer, so this may or may not be saved/
    )
    expect(titles(library)).toEqual(['Chess'])

    sam.setOnline(true)
    await expectMessage('Your last change was not saved. Please make it again.')
    await waitFor(() =>
      expect(library.view.queryByText(/^You are offline\./)).toBeNull()
    )
    await deleteBookmark(library, 'Chess')
    await expectOnServer('Sourdough')
  })

  it('"Check again" finds the server when it is back', async () => {
    sam.trouble('PUT /vault/manifest', 'offline', Infinity)
    sam.trouble('GET /vault/manifest', 'offline', Infinity)
    sam.trouble('GET /', 'offline', Infinity)
    await press(library.view, 'Pin Chess')
    await library.view.findByText(/^The server does not answer\./)
    await press(library.view, 'Check again')
    await library.view.findByText(/^The server does not answer\./)
    sam.repair()
    await press(library.view, 'Check again')
    await waitFor(() =>
      expect(
        library.view.queryByText(/^The server does not answer\./)
      ).toBeNull()
    )
  })
})

it('A save that is refused for being one too many can be made later', async () => {
  sam.trouble('PUT /vault/manifest', {
    status: 429,
    body: { error: 'Too many requests' }
  })
  await press(library.view, 'Add tags to Chess')
  const tags = await dialog('Add Tags to Bookmark')
  await fill(tags, 'Search or create tag', 'games')
  await user.keyboard('{Enter}')
  await expectMessage(/^Failed to create tag: /)
  await user.keyboard('{Enter}')
  await (await row(library, 'Chess')).findByText('games')
})

it('The vault is gone from the server: the device that still has it saves it again', async () => {
  await server.rows(
    'DELETE FROM manifests WHERE vault_id IN (SELECT vault_id FROM vaults JOIN users USING (user_id) WHERE login = ?)',
    login
  )
  expect(await versionsOnServer()).toEqual([])
  await addBookmark(library, { title: 'Maps' })
  await expectOnServer('Sourdough', 'Chess', 'Maps')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('A form that is being filled in stays as it is when another device saves', async () => {
  library.close()
  const popup = await openPage('popup')
  await expectOpen(popup)
  await fill(popup.view, 'Title', 'Maps')
  await fill(popup.view, 'URL', 'https://maps.example/')
  const laptop = await onAnotherDevice({ login })
  await addBookmark(laptop, { title: 'News' })
  laptop.close()
  await switchTo(sam)
  await fillTags(popup.view, 'travel')
  expect(popup.view.getByLabelText('Title')).toHaveValue('Maps')
  await press(popup.view, 'Create')
  await popup.view.findByText('Bookmark saved')
  await expectOnServer('Sourdough', 'Chess', 'Maps', 'News')
})
