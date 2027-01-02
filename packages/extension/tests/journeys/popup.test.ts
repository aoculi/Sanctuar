import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { SITE_ACCESS_REFUSED } from '@/lib/siteAccess'

import { openBrowser, type Browser, type Page } from './support/browser'
import {
  addBookmark,
  choose,
  createAccount,
  createCollection,
  dialog,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  fill,
  fillTags,
  openPage,
  openSettings,
  press,
  row,
  titles,
  user
} from './support/steps'

const BREAD = {
  url: 'https://bread.example/sourdough',
  title: 'Sourdough',
  description: 'Flour and water'
}

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
})

const inPopup = async () => {
  sam.visit(BREAD)
  return createAccount('popup', { login })
}

/** The popup again, on the page in front */
async function reopen(popup: Page) {
  popup.close()
  const page = await openPage('popup')
  await expectOpen(page)
  return page
}

const inLibrary = async () => {
  const library = await openPage('library')
  await expectOpen(library)
  return library
}

/** Choose in one of the two lists of the "Popup" settings, which saves at once */
async function setPopupOption(option: string) {
  const settings = await openSettings('Popup')
  const choice = await settings.view.findByRole('option', { name: option })
  await user.selectOptions(choice.closest('select')!, option)
  await waitFor(() => expect(choice).toHaveProperty('selected', true))
  settings.close()
}

describe('Saving the page in front', () => {
  it('fills in the form from the page, and saves it with a note and tags', async () => {
    const popup = await inPopup()
    await waitFor(() =>
      expect(popup.view.getByLabelText('Title')).toHaveValue('Sourdough')
    )
    expect(popup.view.getByLabelText('URL')).toHaveValue(BREAD.url)
    popup.view.getByRole('button', { name: 'Flour and water' })
    await fill(popup.view, 'Note', 'For Sunday')
    await fillTags(popup.view, 'baking')
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    await press(popup.view, 'Done')
    await waitFor(() => expect(popup.isOpen).toBe(false))

    const library = await inLibrary()
    await expectList(library, ['Sourdough'])
    await (await row(library, 'Sourdough')).findByText('baking')
  })

  it('says when the page is already saved, and where, and can change it', async () => {
    const library = await createAccount('library', { login })
    await createCollection(library, 'Kitchen')
    library.close()
    sam.visit(BREAD)
    let popup = await openPage('popup')
    await expectOpen(popup)
    await press(popup.view, 'Collection: No collection')
    await user.click(
      await screen.findByRole('menuitemradio', { name: 'Kitchen' })
    )
    await press(popup.view, 'Create')
    await popup.view.findByText('in Kitchen')

    // The same page, as another site links to it
    sam.visit({ ...BREAD, url: `${BREAD.url}/?utm_source=mail#top` })
    popup = await reopen(popup)
    await popup.view.findByRole('heading', { name: 'Already bookmarked' })
    popup.view.getByText(/^Saved .* in Kitchen$/)
    await fill(popup.view, 'Title', 'Rye bread')
    await press(popup.view, 'Save')
    await popup.view.findByText('Bookmark updated')
    popup.close()
    await expectList(await inLibrary(), ['Rye bread'])
  })

  it('proposes the collection that was used last', async () => {
    const library = await createAccount('library', { login })
    await createCollection(library, 'Kitchen')
    library.close()
    sam.visit(BREAD)
    let popup = await openPage('popup')
    await expectOpen(popup)
    await press(popup.view, 'Collection: No collection')
    await user.click(
      await screen.findByRole('menuitemradio', { name: 'Kitchen' })
    )
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    sam.visit({ url: 'https://chess.example/', title: 'Chess' })
    popup = await reopen(popup)
    await popup.view.findByRole('button', { name: 'Collection: Kitchen' })
  })

  it('"Undo" after saving brings the form back, and nothing is saved', async () => {
    const popup = await inPopup()
    await fill(popup.view, 'Note', 'For Sunday')
    await press(popup.view, 'Create')
    await press(popup.view, 'Undo')
    expect(await popup.view.findByLabelText('Note')).toHaveValue('For Sunday')
    await popup.view.findByRole('button', { name: 'Create' })
    popup.close()
    const library = await inLibrary()
    await library.view.findByText('No bookmarks yet')
    // Not in the trash either: it was never really there
    await library.view.findByRole('button', { name: /^Trash ?, 0 bookmarks$/ })
  })

  it('"Edit" after saving changes the same bookmark', async () => {
    const popup = await inPopup()
    await press(popup.view, 'Create')
    await press(popup.view, 'Edit')
    await popup.view.findByRole('heading', { name: 'Edit bookmark' })
    await fill(popup.view, 'Title', 'Rye bread')
    await press(popup.view, 'Save')
    await popup.view.findByText('Bookmark updated')
    await press(popup.view, 'Undo')
    await waitFor(() =>
      expect(popup.view.getByLabelText('Title')).toHaveValue('Sourdough')
    )
    popup.close()
    await expectList(await inLibrary(), ['Sourdough'])
  })

  it('removes a saved page, and "Undo" brings it back', async () => {
    let popup = await inPopup()
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    popup = await reopen(popup)
    await press(popup.view, 'Remove')
    await popup.view.findByText('Bookmark removed')
    await press(popup.view, 'Undo')
    await popup.view.findByRole('heading', { name: 'Already bookmarked' })
    await press(popup.view, 'Remove')
    await popup.view.findByText('Bookmark removed')
    popup.close()
    const library = await inLibrary()
    await library.view.findByRole('button', { name: /^Trash ?, 1 bookmark$/ })
  })

  it('a double click on "Create" saves it once', async () => {
    const popup = await inPopup()
    await user.dblClick(
      await popup.view.findByRole('button', { name: 'Create' })
    )
    await popup.view.findByText('Bookmark saved')
    await sam.settle()
    // The other one made the account
    expect(sam.sent('PUT /vault/manifest')).toHaveLength(2)
    popup.close()
    await expectList(await inLibrary(), ['Sourdough'])
  })

  it('can hide it from the list', async () => {
    const popup = await inPopup()
    await user.click(await popup.view.findByLabelText(/^Hide from list/))
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    popup.close()
    const library = await inLibrary()
    await library.view.findByText('The only bookmark here is hidden')
    await press(library.view, 'Hidden')
    await expectList(library, ['Sourdough'])
  })

  it('keeps the form when the server cannot be reached, to try again', async () => {
    const popup = await inPopup()
    await fill(popup.view, 'Note', 'For Sunday')
    sam.trouble('PUT /vault/manifest', 'offline', Infinity)
    await press(popup.view, 'Create')
    await expectMessage(
      /^The server did not answer, so this may or may not be saved/
    )
    expect(popup.view.getByLabelText('Note')).toHaveValue('For Sunday')
    sam.repair()
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    popup.close()
    await expectList(await inLibrary(), ['Sourdough'])
  })

  it('says that a page of the browser cannot be saved', async () => {
    sam.visit({ url: 'chrome://settings', title: 'Settings' })
    const popup = await createAccount('popup', { login })
    await popup.view.findByText('Cannot bookmark internal browser pages')
    expect(popup.view.getByLabelText('URL')).toHaveValue('')
  })

  it('opens the bookmarks in a tab, and closes', async () => {
    const popup = await inPopup()
    await press(popup.view, 'Create')
    await press(popup.view, 'Open my bookmarks')
    await waitFor(() => expect(popup.isOpen).toBe(false))
    expect(sam.opened).toEqual([expect.stringMatching(/\/app\.html$/)])
  })
})

describe('The popup settings', () => {
  it('"Save immediately" saves the page as soon as the popup opens, once', async () => {
    ;(await inPopup()).close()
    await setPopupOption('Save immediately')
    let popup = await openPage('popup')
    await popup.view.findByText('Bookmark saved')
    popup.close()
    popup = await openPage('popup')
    await popup.view.findByRole('heading', { name: 'Already bookmarked' })
    popup.close()
    await expectList(await inLibrary(), ['Sourdough'])
  })

  it('"Close the popup automatically" closes it after saving', async () => {
    ;(await inPopup()).close()
    await setPopupOption('Close the popup automatically')
    const popup = await openPage('popup')
    await expectOpen(popup)
    await press(popup.view, 'Create')
    await popup.view.findByText(/^Closing…/)
    await waitFor(() => expect(popup.isOpen).toBe(false))
    await expectList(await inLibrary(), ['Sourdough'])
  })

  it('the badge shows on saved pages, until it is turned off', async () => {
    const popup = await inPopup()
    await press(popup.view, 'Create')
    // First on the page in front, and then also when it is opened again
    const front = sam.tabs.find((tab) => tab.active)
    await waitFor(() => expect(sam.badge.get(front?.id)).toBe('✓'))
    popup.close()
    const saved = sam.visit(BREAD)
    await waitFor(() => expect(sam.badge.get(saved.id)).toBe('✓'))
    const other = sam.visit({ url: 'https://chess.example/', title: 'Chess' })
    await waitFor(() => expect(sam.badge.get(other.id)).toBe(''))

    const settings = await openSettings('Popup')
    await user.click(
      await settings.view.findByLabelText(
        "Show a badge on pages you've already saved"
      )
    )
    const again = sam.visit(BREAD)
    await waitFor(() => expect(sam.badge.get(again.id)).toBe(''))
  })
})

describe('From the menu of the popup', () => {
  it.each([
    ['Tags', 'tags', 'Search or create tag'],
    ['Settings', 'settings', 'API Base URL'],
    ['Help', 'help', 'Getting Started with Sanctuar']
  ] as const)('opens %s in the library', async (entry, route, shown) => {
    const popup = await inPopup()
    await choose(popup, entry)
    expect(sam.opened).toEqual([
      expect.stringMatching(new RegExp(`/app\\.html\\?route=${route}$`))
    ])
    popup.close()
    const { view } = await sam.openLibrary(route)
    await waitFor(() =>
      expect(
        view.queryByText(shown) ?? view.queryByLabelText(shown)
      ).toBeVisible()
    )
  })

  it('saves all open tabs, except those that are saved or cannot be', async () => {
    const popup = await inPopup()
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    sam.visit({ url: 'https://chess.example/', title: 'Chess' })
    sam.visit({ url: 'https://maps.example/', title: 'Maps' })
    sam.visit({ url: 'chrome://extensions', title: 'Extensions' })
    await choose(popup, 'Save all open tabs…')
    const question = await dialog('Save 2 open tabs?')
    question.getByText(/Skipping 1 already saved/)
    await press(question, 'Save tabs')
    await expectMessage(/^Saved 2 tabs with tag "\d{4}-\d\d-\d\d"/)
    popup.close()
    const library = await inLibrary()
    await expectListed(library, 'Sourdough', 'Chess', 'Maps')
    await (await row(library, 'Maps')).findByText(/^\d{4}-\d\d-\d\d$/)
  })

  it('makes one blank bookmark after another, instead of the page in front', async () => {
    const popup = await inPopup()
    for (const title of ['Chess', 'Maps']) {
      await choose(popup, 'New blank bookmark')
      await waitFor(() =>
        expect(popup.view.getByLabelText('URL')).toHaveValue('')
      )
      expect(popup.view.getByLabelText('Title')).toHaveValue('')
      await fill(popup.view, 'Title', title)
      await fill(popup.view, 'URL', `https://${title}.example/`)
      await press(popup.view, 'Create')
      await popup.view.findByText('Bookmark saved')
    }
    popup.close()
    const library = await inLibrary()
    await expectListed(library, 'Chess', 'Maps')
    expect(titles(library)).toHaveLength(2)
  })

  it('makes a blank bookmark when the page in front is already saved', async () => {
    let popup = await inPopup()
    await press(popup.view, 'Create')
    await popup.view.findByText('Bookmark saved')
    popup = await reopen(popup)
    await popup.view.findByRole('heading', { name: 'Already bookmarked' })
    await choose(popup, 'New blank bookmark')
    await popup.view.findByRole('button', { name: 'Create' })
    expect(popup.view.getByLabelText('URL')).toHaveValue('')
  })

  it('reads the title again from the page that is open', async () => {
    const library = await createAccount('library', { login })
    await addBookmark(library, {
      title: 'Old title',
      url: 'https://bread.example/new'
    })
    library.close()
    sam.visit({ url: 'https://bread.example/new', title: 'Rye &amp; co' })
    const popup = await openPage('popup')
    await popup.view.findByRole('heading', { name: 'Already bookmarked' })
    await press(popup.view, 'Re-fetch title and icon from the page')
    await waitFor(() =>
      expect(popup.view.getByLabelText('Title')).toHaveValue('Rye &amp; co')
    )
    expect(sam.contacted).toEqual([])
    await press(popup.view, 'Save')
    await popup.view.findByText('Bookmark updated')
  })

  it('reads the title of a page that is not open, once it may contact the site', async () => {
    sam.sites['https://maps.example/'] =
      '<title>Maps &amp; more</title><meta name="description" content="Old maps">'
    const popup = await inPopup()
    await choose(popup, 'New blank bookmark')
    await fill(popup.view, 'Title', 'To read')
    await fill(popup.view, 'URL', 'https://maps.example/')
    await press(popup.view, 'Create')
    await press(popup.view, 'Edit')

    sam.allowsSites = false
    await press(popup.view, 'Re-fetch title and icon from the page')
    await expectMessage(SITE_ACCESS_REFUSED)
    expect(sam.contacted).toEqual([])

    sam.allowsSites = true
    await press(popup.view, 'Re-fetch title and icon from the page')
    await popup.view.findByRole('button', { name: 'Old maps' })
    await waitFor(() =>
      expect(popup.view.getByLabelText('Title')).toHaveValue('Maps & more')
    )
    expect(sam.contacted).toEqual(['https://maps.example/'])
  })
})
