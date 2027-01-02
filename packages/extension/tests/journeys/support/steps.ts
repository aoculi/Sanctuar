/** What a user does, for the journeys to read like a story */
import {
  act,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'

import { dataTransfer } from '../../helpers/drag'
import { moveClock } from '../../../../api/tests/journeys/clock'
import {
  currentBrowser,
  dialog,
  openBrowser,
  type Browser,
  type Page
} from './browser'
import { server } from './server'

export const LOGIN = 'sam@example.com'
export const PASSWORD = 'copper violin marsh'
export const NEW_PASSWORD = 'walnut harbour sketch'
export const PIN = '493817'

export const WHERE = ['popup', 'library'] as const
export type Where = (typeof WHERE)[number]

/** Something to look in: a page, a dialog, a row */
type View = ReturnType<typeof within>
type Name = string | RegExp

export const user = userEvent.setup()

export const openPage = (where: Where) =>
  where === 'popup'
    ? currentBrowser().openPopup()
    : currentBrowser().openLibrary()

export const press = async (view: View, name: Name) =>
  user.click(await view.findByRole('button', { name }))

/** Replace what a field contains */
export async function fill(view: View, label: Name, text: string) {
  const field = await view.findByLabelText(label)
  // Forms are disabled while they wait for the server
  await waitFor(() => expect(field).toBeEnabled())
  await user.clear(field)
  if (text) await user.type(field, text)
}

/** Type a PIN into the open form or dialog, which sends it at the last digit */
export async function typePin(view: View, pin: string) {
  await user.click(await view.findByLabelText('PIN digit 1 of 6'))
  await user.keyboard(pin)
}

/** Time goes by, here and on the server, without anyone touching the computer */
export async function wait(ms: number) {
  moveClock(ms)
  await server.moveClock(ms)
}
export const SECOND = 1000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

// --- Accounts ----------------------------------------------------------------

type Form = { login?: string; password?: string; confirm?: string }

/** Fill in the sign-up form and send it, without looking at what happens */
export async function signUp(
  page: Page,
  { login = LOGIN, password = PASSWORD, confirm = password }: Form = {}
) {
  if (!page.view.queryByLabelText('Confirm password')) {
    await press(page.view, 'Not registered? Create an account')
  }
  await fill(page.view, 'Email or username', login)
  await fill(page.view, 'Password', password)
  await fill(page.view, 'Confirm password', confirm)
  await press(page.view, 'Create Account')
}

/** Fill in the sign-in form and send it, without looking at what happens */
export async function signIn(
  page: Page,
  { login = LOGIN, password = PASSWORD }: Form = {}
) {
  await fill(page.view, 'Email or username', login)
  await fill(page.view, 'Password', password)
  await press(page.view, 'Unlock Vault')
}

/** With the password, after the vault was locked */
export async function unlock(page: Page, password = PASSWORD) {
  await fill(page.view, 'Password', password)
  await press(page.view, 'Unlock')
}

/** The vault is open, and shows this many bookmarks */
export async function expectOpen(page: Page, bookmarks?: number) {
  if (page.kind === 'popup') {
    await page.view.findByLabelText('URL')
    return
  }
  await page.view.findByRole('button', {
    name: collectionNamed('All Bookmarks', bookmarks)
  })
}

/** The button of a collection in the library, which also says how many it has */
export const collectionNamed = (name: string, bookmarks?: number) =>
  new RegExp(
    `^${name} ?, ${bookmarks === undefined ? '\\d+ bookmarks?' : count(bookmarks, 'bookmark')}$`
  )

export const count = (n: number, what: string) =>
  `${n} ${what}${n === 1 ? '' : 's'}`

/** The settings page, in a tab of its own, on one of its tabs */
export async function openSettings(
  tab: 'API' | 'Security' | 'Popup' | 'History' | 'Import' | 'Export'
) {
  const page = await currentBrowser().openLibrary('settings')
  await user.click(await page.view.findByRole('tab', { name: tab }))
  return page
}

/** An entry of the main menu of the popup or the library */
export async function choose(page: Page, entry: Name) {
  const isPopup = page.kind === 'popup'
  await press(page.view, isPopup ? 'Menu' : 'Main menu')
  // The menu of the popup is outside of the page
  const menu = isPopup ? screen : page.view
  await user.click(await menu.findByRole('menuitem', { name: entry }))
}

export const logOut = (page: Page) =>
  choose(page, page.kind === 'popup' ? 'Logout' : 'Sign out')

/** Set a PIN in the settings */
export async function setPin(pin = PIN) {
  const settings = await openSettings('Security')
  await user.click(
    await settings.view.findByLabelText('Use PIN code (6 digits)')
  )
  const setup = await dialog('Setup PIN')
  await typePin(setup, pin)
  await setup.findByText('Confirm your PIN')
  await typePin(setup, pin)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await settings.view.findByText(
    'Unlocks the vault after an auto-lock or a browser restart.'
  )
  settings.close()
}

/** Nobody touches the computer for longer than the auto-lock waits */
export async function stayIdle(ms = 21 * MINUTE) {
  await wait(ms)
  await runBackground()
}

/** What the background does by itself, such as locking, and until it is done */
export const runBackground = () =>
  act(async () => {
    currentBrowser().runBackground()
    await new Promise((done) => setTimeout(done, 50))
  })

// --- Bookmarks in the library ------------------------------------------------

type BookmarkInput = { title: string; url?: string }

const webAddress = ({ title, url }: BookmarkInput) =>
  url ?? `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/`

/** Add a bookmark by hand, and wait until it is saved */
export async function addBookmark(page: Page, ...bookmarks: BookmarkInput[]) {
  for (const bookmark of bookmarks) {
    await press(page.view, 'Add bookmark')
    const form = await dialog('Add Bookmark')
    await fill(form, 'Title', bookmark.title)
    await fill(form, 'URL', webAddress(bookmark))
    await press(form, 'Save')
    await expectClosed()
    await expectListed(page, bookmark.title)
  }
}

/** Titles in the list in front, in order. Each row has a checkbox with its title */
export const titles = (page: Page) =>
  [
    ...page.element.querySelectorAll(
      '[data-bookmark-row] [aria-label^="Select "], [data-trash-row] [aria-label^="Select "]'
    )
  ].map((box) => box.getAttribute('aria-label')!.slice('Select '.length))

export const expectListed = (page: Page, ...wanted: string[]) =>
  waitFor(() => expect(titles(page)).toEqual(expect.arrayContaining(wanted)))

/** Exactly these, in this order */
export const expectList = (page: Page, wanted: string[]) =>
  waitFor(() => expect(titles(page)).toEqual(wanted))

/** The row of a bookmark, in the list or in the trash */
export async function row(page: Page, title: string) {
  const box = await page.view.findByLabelText(`Select ${title}`)
  return within(
    box.closest<HTMLElement>('[data-bookmark-row], [data-trash-row]')!
  )
}

export const select = async (page: Page, ...wanted: string[]) => {
  for (const title of wanted) {
    await user.click(await page.view.findByLabelText(`Select ${title}`))
  }
}

/** No dialog is open any more, so what it did is saved */
export const expectClosed = () =>
  waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

/** A short message at the bottom of the page, also while a dialog is open */
export const expectMessage = (text: Name) => screen.findByText(text)

/**
 * The same account on a browser that never saw it: what it shows comes from the
 * server, and not from a copy on the device. It is in front from now on
 */
export async function onAnotherDevice(form?: Form, where: Where = 'library') {
  await currentBrowser().settle()
  const browser = await openBrowser()
  const page = await openPage(where)
  await signIn(page, form)
  await expectOpen(page)
  return Object.assign(page, { browser })
}

/** Put the computer with this browser in front, and leave the other as it is */
export async function switchTo(browser: Browser) {
  await currentBrowser().settle()
  return browser.use()
}

/** Import a file in the settings, and read what the app says about it */
export async function importFile(
  content: string,
  message: Name,
  name = 'bookmarks.html'
) {
  const settings = await openSettings('Import')
  await settings.view.findByText('No file selected')
  await user.upload(
    settings.element.querySelector<HTMLInputElement>('input[type=file]')!,
    new File([content], name)
  )
  await press(settings.view, 'Import Bookmarks')
  await expectMessage(message)
  return settings
}

/** Answer the question in the dialog */
export async function answer(question: Name, button: Name) {
  await press(await dialog(question), button)
  await expectClosed()
}

export async function deleteBookmark(page: Page, title: string) {
  await press(page.view, `Delete ${title}`)
  await answer('Delete this bookmark?', 'Delete bookmark')
  await page.view.findByText('Bookmark deleted')
}

export const openCollection = async (page: Page, name: string) =>
  press(page.view, collectionNamed(name))

export async function createCollection(page: Page, name: string) {
  await press(page.view, 'New collection')
  await user.type(
    await page.view.findByLabelText('Collection name'),
    `${name}{Enter}`
  )
  await page.view.findByRole('button', { name: collectionNamed(name) })
}

/** Drag a collection onto the upper or the lower edge of another, or its middle */
export async function dragCollection(
  page: Page,
  name: string,
  where: 'above' | 'into' | 'below',
  target: string
) {
  const entry = (wanted: string) =>
    page.view
      .getByRole('button', { name: collectionNamed(wanted) })
      .closest<HTMLElement>('[draggable]')!
  const place = entry(target)
  // Nothing has a size here
  place.getBoundingClientRect = () => new DOMRect(0, 0, 200, 40)
  const clientY = { above: 2, into: 20, below: 38 }[where]
  const transfer = { dataTransfer: dataTransfer() }
  // happy-dom leaves the place of the mouse out of its events
  const drag = (type: 'dragStart' | 'dragOver' | 'drop', on: HTMLElement) =>
    fireEvent(on, Object.assign(createEvent[type](on, transfer), { clientY }))
  drag('dragStart', entry(name))
  drag('dragOver', place)
  drag('drop', place)
}

/** Add tags in the form of a bookmark, which creates those that do not exist */
export async function fillTags(form: View, ...tags: string[]) {
  for (const tag of tags) {
    const field = form.getByPlaceholderText('Add or create tags…')
    await waitFor(() => expect(field).toBeEnabled())
    await user.type(field, `${tag}{Enter}`)
    await form.findByTitle(`Remove ${tag}`)
  }
}

/** A new account, signed in on the browser in front, and its open page */
export async function createAccount(where: Where = 'library', form?: Form) {
  const page = await openPage(where)
  await signUp(page, form)
  await expectOpen(page)
  await currentBrowser().settle()
  return page
}

// --- What the server has -----------------------------------------------------

export const accountsOnServer = async () =>
  (await server.rows<{ login: string }>('SELECT login FROM users')).map(
    ({ login }) => login
  )

/** Neither the password nor anything else secret was in a request */
export function expectNeverSent(...secrets: string[]) {
  const { requests } = currentBrowser()
  expect(requests.length).toBeGreaterThan(0)
  for (const secret of secrets) {
    expect(
      requests.filter(({ body }) => body.includes(secret)),
      `"${secret}" was sent to the server`
    ).toEqual([])
  }
}

export { dialog, within }
