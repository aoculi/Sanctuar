/** What a user does, for the journeys to read like a story */
import { within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'

import { moveClock } from '../../../../api/tests/journeys/clock'
import { currentBrowser, dialog, type Page } from './browser'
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
