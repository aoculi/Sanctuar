import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  currentBrowser,
  openBrowser,
  type Browser,
  type Page
} from './support/browser'
import { expectConsoleError } from '../helpers/console'
import { server } from './support/server'
import {
  addBookmark,
  createAccount,
  dialog,
  expectNeverSent,
  expectOpen,
  fill,
  logOut,
  MINUTE,
  openPage,
  openSettings,
  PASSWORD,
  PIN,
  press,
  runBackground,
  setPin,
  signIn,
  stayIdle,
  typePin,
  user,
  wait,
  WHERE
} from './support/steps'

const WRONG_PIN = '111111'

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
  const library = await createAccount('library', { login })
  await addBookmark(library, { title: 'Recipes' })
  library.close()
})

/** Locked: asks for the password, and the key is gone from this device */
async function expectLocked(page: Page) {
  await page.view.findByRole('heading', { name: 'Unlock your vault' })
  expect(Object.keys(sam.storage.inMemory())).toEqual([])
  expect(page.element).not.toHaveTextContent('Recipes')
}

/** Not just still on the screen: a lock would have taken the key by now */
async function expectStillOpen(page: Page) {
  expect(Object.keys(currentBrowser().storage.inMemory())).toContain('keystore')
  await expectOpen(page, 1)
  expect(
    page.view.queryByRole('heading', { name: 'Unlock your vault' })
  ).toBeNull()
}

const pinsOnServer = async () =>
  (
    await server.rows(
      'SELECT pin_id FROM device_pins JOIN users USING (user_id) WHERE login = ?',
      login
    )
  ).length

describe.each(WHERE)('Without a PIN, in the %s', (where) => {
  it('the password opens the vault after it was idle for too long', async () => {
    const page = await openPage(where)
    await expectOpen(page, 1)
    await stayIdle(19 * MINUTE)
    await expectStillOpen(page)

    await stayIdle(2 * MINUTE)
    await expectLocked(page)

    await fill(page.view, 'Password', 'not the password')
    await press(page.view, 'Unlock')
    await page.view.findByRole('alert')
    await expectLocked(page)

    await fill(page.view, 'Password', PASSWORD)
    await press(page.view, 'Unlock')
    await expectOpen(page, 1)
    expectNeverSent(PASSWORD)
  })

  it('the password opens the vault after a browser restart, also offline', async () => {
    await sam.restart()
    sam.setOnline(false)
    const page = await openPage(where)
    await expectLocked(page)
    await fill(page.view, 'Password', PASSWORD)
    await press(page.view, 'Unlock')
    await expectOpen(page, 1)
    sam.setOnline(true)
  })
})

it('Using the vault keeps it open', async () => {
  const library = await openPage('library')
  await expectOpen(library, 1)
  for (let i = 0; i < 4; i++) {
    await wait(15 * MINUTE)
    await user.click(
      await library.view.findByLabelText('Search bookmarks or tags')
    )
    await runBackground()
  }
  await expectStillOpen(library)
})

it('In Firefox, the vault locks by itself too', async () => {
  const firefox = await openBrowser('firefox')
  const library = await openPage('library')
  await signIn(library, { login })
  await expectOpen(library, 1)
  await stayIdle(19 * MINUTE)
  await expectStillOpen(library)
  await stayIdle(2 * MINUTE)
  await library.view.findByRole('heading', { name: 'Unlock your vault' })
  expect(Object.keys(firefox.storage.inMemory())).toEqual([])
})

it('The time until the lock can be changed in the settings', async () => {
  const settings = await openSettings('Security')
  await user.selectOptions(
    await settings.view.findByLabelText('Auto-lock Timeout'),
    '1 hour'
  )
  settings.close()
  const library = await openPage('library')
  await expectOpen(library, 1)
  await stayIdle(59 * MINUTE)
  await expectStillOpen(library)
  await stayIdle(2 * MINUTE)
  await expectLocked(library)
})

describe.each(WHERE)('With a PIN, in the %s', (where) => {
  beforeEach(() => setPin())

  it('the PIN opens the vault after an auto-lock', async () => {
    const page = await openPage(where)
    await expectOpen(page, 1)
    await stayIdle()
    await page.view.findByRole('heading', { name: 'Enter PIN' })
    await typePin(page.view, PIN)
    await expectOpen(page, 1)
    expectNeverSent(PIN)
  })

  it('the PIN opens the vault after a browser restart', async () => {
    await sam.restart()
    const page = await openPage(where)
    await page.view.findByRole('heading', { name: 'Enter PIN' })
    await typePin(page.view, PIN)
    await expectOpen(page, 1)
  })

  it('offline, the PIN works after an auto-lock but not after a restart', async () => {
    const page = await openPage(where)
    await expectOpen(page, 1)
    sam.setOnline(false)
    await stayIdle()
    await page.view.findByRole('heading', { name: 'Enter PIN' })
    await typePin(page.view, PIN)
    await expectOpen(page, 1)

    await sam.restart()
    const again = await openPage(where)
    await typePin(again.view, PIN)
    await again.view.findByText(/server|connection|offline/i, {
      selector: '[role=alert] *'
    })
    sam.setOnline(true)
    await typePin(again.view, PIN)
    await expectOpen(again, 1)
  })

  it('a wrong PIN counts down, and a right one starts again', async () => {
    await sam.restart()
    const page = await openPage(where)
    await typePin(page.view, WRONG_PIN)
    await page.view.findByText('Invalid PIN. 2 attempts remaining.')
    await typePin(page.view, WRONG_PIN)
    await page.view.findByText('Invalid PIN. 1 attempt remaining.')
    await typePin(page.view, PIN)
    await expectOpen(page, 1)

    await sam.restart()
    const again = await openPage(where)
    await typePin(again.view, WRONG_PIN)
    await again.view.findByText('Invalid PIN. 2 attempts remaining.')
  })

  it('three wrong PINs end it, here and on the server, and the password helps', async () => {
    await sam.restart()
    const page = await openPage(where)
    for (const left of ['2 attempts', '1 attempt']) {
      await typePin(page.view, WRONG_PIN)
      await page.view.findByText(`Invalid PIN. ${left} remaining.`)
    }
    await typePin(page.view, WRONG_PIN)
    await page.view.findByText(/^Too many failed attempts\./)
    expect(await pinsOnServer()).toBe(0)

    // Opening it again does not help
    page.close()
    const again = await openPage(where)
    await again.view.findByText(/^Too many failed attempts\./)
    await press(again.view, 'Logout')
    await signIn(again, { login })
    await expectOpen(again, 1)

    // The PIN works again from now on
    await sam.settle()
    await sam.restart()
    const last = await openPage(where)
    await typePin(last.view, PIN)
    await expectOpen(last, 1)
  })

  it('logging out keeps the PIN for the next sign-in', async () => {
    const page = await openPage(where)
    await expectOpen(page, 1)
    await logOut(page)
    await signIn(page, { login })
    await expectOpen(page, 1)
    await sam.settle()
    await stayIdle()
    await typePin(page.view, PIN)
    await expectOpen(page, 1)
  })
})

describe('In the settings, a PIN', () => {
  it('must be typed twice the same', async () => {
    const settings = await openSettings('Security')
    const box = await settings.view.findByLabelText('Use PIN code (6 digits)')
    await user.click(box)
    const setup = await dialog('Setup PIN')
    await typePin(setup, PIN)
    await setup.findByText('Confirm your PIN')
    await typePin(setup, WRONG_PIN)
    await setup.findByText('PINs do not match. Please try again.')
    expect(await pinsOnServer()).toBe(0)

    await press(setup, 'Back')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(box).not.toBeChecked()
  })

  it('is removed with the PIN itself, and the password is needed again', async () => {
    await setPin()
    expect(await pinsOnServer()).toBe(1)

    const settings = await openSettings('Security')
    const box = await settings.view.findByLabelText('Use PIN code (6 digits)')
    expect(box).toBeChecked()
    await user.click(box)
    const asked = await dialog('Verify PIN')
    await typePin(asked, WRONG_PIN)
    await asked.findByText('Invalid PIN')
    expect(await pinsOnServer()).toBe(1)
    await typePin(asked, PIN)
    await settings.view.findByText(/^Without a PIN, your password is needed/)
    expect(box).not.toBeChecked()
    await sam.settle()
    expect(await pinsOnServer()).toBe(0)
    settings.close()

    await stayIdle()
    await expectLocked(await openPage('popup'))
  })

  it('cannot be set without a connection, which it says', async () => {
    const settings = await openSettings('Security')
    expectConsoleError(/^\[Settings\] PIN setup error/)
    sam.setOnline(false)
    await user.click(
      await settings.view.findByLabelText('Use PIN code (6 digits)')
    )
    const setup = await dialog('Setup PIN')
    await typePin(setup, PIN)
    await setup.findByText('Confirm your PIN')
    await typePin(setup, PIN)
    await setup.findByText(/server|connection/i)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    sam.setOnline(true)
  })
})
