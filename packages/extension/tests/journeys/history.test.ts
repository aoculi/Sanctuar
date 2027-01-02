import { screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import {
  addBookmark,
  answer,
  createAccount,
  DAY,
  deleteBookmark,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  HOUR,
  onAnotherDevice,
  openPage,
  openSettings,
  press,
  titles,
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
})

/** Buttons of the versions in the list, newest first */
const versions = (page: Page) =>
  page.view.findAllByRole('button', { name: /^Restore the version of / })

it('an earlier version can be looked into and restored, and that can be undone', async () => {
  await addBookmark(library, { title: 'Sourdough' }, { title: 'Chess' })
  await deleteBookmark(library, 'Sourdough')
  await deleteBookmark(library, 'Chess')
  library.close()

  const settings = await openSettings('History')
  await settings.view.findByText(/^Now: 0 bookmarks/)
  const [first, second] = await settings.view.findAllByRole('button', {
    name: /^Show what is in the version of /
  })
  await sam.settle()
  second.click()
  await settings.view.findByText(/^2 bookmarks/)
  expect(first).toBeInTheDocument()

  const before = await versions(settings)
  before[1].click()
  await answer(/^Restore the version of /, 'Restore')
  await expectMessage(
    /^Restored the version of .*To undo, restore the first one/
  )
  await settings.view.findByText(/^Now: 2 bookmarks/)

  const other = await onAnotherDevice({ login })
  await expectListed(other, 'Sourdough', 'Chess')
  other.close()
  sam.use()

  await waitFor(async () =>
    expect((await versions(settings)).length).toBe(before.length + 1)
  )
  ;(await versions(settings))[0].click()
  await answer(/^Restore the version of /, 'Restore')
  await settings.view.findByText(/^Now: 0 bookmarks/)
})

it('"Cancel" restores nothing', async () => {
  await addBookmark(library, { title: 'Sourdough' }, { title: 'Chess' })
  library.close()
  const settings = await openSettings('History')
  ;(await versions(settings))[0].click()
  await answer(/^Restore the version of /, 'Cancel')
  settings.close()
  library = await openPage('library')
  await expectListed(library, 'Sourdough', 'Chess')
})

it('a new account has no earlier versions', async () => {
  library.close()
  const settings = await openSettings('History')
  await settings.view.findByText(/^There are no earlier versions yet/)
})

it('old versions go away after a month, but never the latest ones', async () => {
  const names = Array.from({ length: 13 }, (_, i) => `Page ${i + 1}`)
  for (const title of names) {
    await addBookmark(library, { title })
    await wait(HOUR / 4)
  }
  library.close()
  const before = (await versions(await openSettings('History'))).length
  expect(before).toBeGreaterThanOrEqual(10)
  sam.closePages()

  await wait(31 * DAY)
  const page = await onAnotherDevice({ login })
  await addBookmark(page, { title: 'One more' })
  expect(titles(page)).toHaveLength(14)
  page.close()
  const settings = await openSettings('History')
  expect(await versions(settings)).toHaveLength(10)
  expect(screen.queryByRole('alert')?.textContent ?? '').toBe('')
})
