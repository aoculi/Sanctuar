import { waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { expectConsoleError } from '../helpers/console'
import { openBrowser, type Browser } from './support/browser'
import { server } from './support/server'
import {
  addBookmark,
  createAccount,
  DAY,
  dialog,
  expectNeverSent,
  expectListed,
  expectMessage,
  expectOpen,
  fill,
  HOUR,
  logOut,
  MINUTE,
  openPage,
  openSettings,
  PASSWORD,
  press,
  runBackground,
  SECOND,
  signIn,
  user,
  wait,
  WHERE
} from './support/steps'

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
})

const openSessions = async () =>
  (
    await server.rows(
      `SELECT session_id FROM sessions JOIN users USING (user_id)
       WHERE login = ? AND revoked_at IS NULL`,
      login
    )
  ).length

describe.each(WHERE)('Signing in and out in the %s', (where) => {
  it('opens the same vault again, and leaves nothing behind in between', async () => {
    const page = await createAccount(where, { login })
    await logOut(page)
    await page.view.findByRole('heading', { name: 'Sign In' })
    await sam.settle()

    expect(await openSessions()).toBe(0)
    expect(Object.keys(sam.storage.inMemory())).toEqual([])
    const left = JSON.stringify(sam.storage.onDisk())
    expect(left).not.toMatch(/token|ciphertext|wrappedMk/)
    expect(left).not.toContain(login)

    await signIn(page, { login })
    await expectOpen(page, 0)
    expect(await openSessions()).toBe(1)
    expectNeverSent(PASSWORD)
  })

  it('refuses a wrong password and an unknown login with the same words', async () => {
    const page = await createAccount(where, { login })
    await logOut(page)

    await signIn(page, { login, password: 'not the password' })
    await page.view.findByText('Invalid credentials')
    await signIn(page, { login: 'nobody@example.com' })
    await page.view.findByText('Invalid credentials')

    await signIn(page, { login })
    await expectOpen(page, 0)
  })

  it('says how long to wait after too many wrong passwords, and then works', async () => {
    await createAccount(where, { login })
    // The limit is per address: signing up counted on the other one
    await openBrowser()
    const page = await openPage(where)
    for (let i = 0; i < 5; i++) {
      await signIn(page, { login, password: `wrong number ${i}` })
      await page.view.findByText('Invalid credentials')
    }
    await signIn(page, { login })
    const secondsLeft = async () => {
      const words = /^Too many tries\. Try again in (\d+) seconds\.$/
      const { textContent } = await page.view.findByText(words)
      return Number(words.exec(textContent!)![1])
    }
    const first = await secondsLeft()
    expect(first).toBeGreaterThan(40)

    await wait(30 * SECOND)
    await press(page.view, 'Unlock Vault')
    await waitFor(async () =>
      expect(await secondsLeft()).toBeLessThanOrEqual(first - 30)
    )
    expect(await secondsLeft()).toBeGreaterThan(first - 40)

    await wait(30 * SECOND)
    await press(page.view, 'Unlock Vault')
    await expectOpen(page, 0)
  })

  it.each([
    ['POST /auth/prelogin', 'offline'],
    ['POST /auth/login', 'offline'],
    ['POST /auth/login', 'lost']
  ] as const)(
    'losing the connection (%s, %s) only needs another try',
    async (request, how) => {
      const page = await createAccount(where, { login })
      await logOut(page)
      await page.view.findByRole('heading', { name: 'Sign In' })
      sam.trouble(request, how)
      await signIn(page, { login })
      await page.view.findByText(/^Unable to reach the server/)
      await press(page.view, 'Unlock Vault')
      await expectOpen(page, 0)
    }
  )

  it('never shows an empty vault when it could not be loaded', async () => {
    const library = await createAccount('library', { login })
    await addBookmark(library, { title: 'Recipes' })
    library.close()
    const device = await openBrowser()
    const page = await openPage(where)
    device.trouble('GET /vault/manifest', 'offline', Infinity)
    await signIn(page, { login })
    if (where === 'library') {
      await page.view.findByText(
        'You are signed in, but your bookmarks could not be loaded. Please try again.'
      )
      device.repair()
      await press(page.view, 'Unlock Vault')
      await expectOpen(page, 1)
    } else {
      await page.view.findByText(/^The server does not answer\./)
      await fill(page.view, 'Title', 'Sourdough')
      await fill(page.view, 'URL', 'https://bread.example/')
      expectConsoleError(/^Failed to load the manifest:/)
      await press(page.view, 'Create')
      await expectMessage(
        'Your bookmarks could not be loaded. Please try again.'
      )
      device.repair()
      await press(page.view, 'Check again')
      await waitFor(() =>
        expect(Object.keys(device.storage.onDisk())).toContain(
          'encrypted_manifest'
        )
      )
      await press(page.view, 'Create')
      await page.view.findByText('Bookmark saved')
    }
    const again = await openPage('library')
    await expectListed(again, 'Recipes')
  })

  it('logs out at once without a connection', async () => {
    const page = await createAccount(where, { login })
    sam.setOnline(false)
    await logOut(page)
    await page.view.findByRole('heading', { name: 'Sign In' })
    expect(Object.keys(sam.storage.inMemory())).toEqual([])
    expect(JSON.stringify(sam.storage.onDisk())).not.toContain('ciphertext')

    await signIn(page, { login })
    await page.view.findByText(/^Unable to reach the server/)
    sam.setOnline(true)
    await press(page.view, 'Unlock Vault')
    await expectOpen(page, 0)
    // The server could not be told: that session stays until it is signed out in
    // the settings, or until it ends by itself
    expect(await openSessions()).toBe(2)
  })

  it('logging out closes the vault in the other page too', async () => {
    const page = await createAccount(where, { login })
    const other = await openPage(where === 'popup' ? 'library' : 'popup')
    await expectOpen(other)
    await logOut(page)
    await other.view.findByRole('heading', { name: 'Sign In' })
  })
})

describe('A session', () => {
  it('goes on while the token is renewed in the background', async () => {
    await createAccount('library', { login })
    sam.closePages()
    for (let hours = 0; hours < 5; hours++) {
      await wait(HOUR)
      await sam.restart()
      await sam.settle()
    }
    expect(sam.sent('POST /auth/refresh').length).toBeGreaterThan(0)

    const popup = await openPage('popup')
    await fill(popup.view, 'Password', PASSWORD)
    await press(popup.view, 'Unlock')
    await expectOpen(popup)
    expect(await openSessions()).toBe(1)
  })

  it.each(WHERE)(
    'that ended after a month away needs a new sign-in (%s)',
    async (where) => {
      await createAccount(where, { login })
      sam.closePages()
      await wait(31 * DAY)
      await sam.restart()

      const page = await openPage(where)
      await page.view.findByText(
        /^This device was signed out because it had not connected for a long time\./
      )
      await signIn(page, { login })
      await expectOpen(page, 0)
      expect(page.view.queryByText(/This device was signed out/)).toBeNull()
    }
  )

  it.each(WHERE)(
    'asks for the password after half a year, even if it is used every week (%s)',
    async (where) => {
      await createAccount(where, { login })
      sam.closePages()
      for (let days = 0; days < 182; days += 14) {
        await wait(14 * DAY)
        await sam.restart()
        await sam.settle()
      }
      const page = await openPage(where)
      await page.view.findByText(
        /^You have been signed in on this device for a long time\./
      )
      await signIn(page, { login })
      await expectOpen(page, 0)
    }
  )

  it.each(WHERE)(
    'ended from another device closes the vault here, and says why (%s)',
    async (where) => {
      const page = await createAccount(where, { login })

      await openBrowser('firefox')
      const elsewhere = await openPage('library')
      await signIn(elsewhere, { login })
      await expectOpen(elsewhere, 0)
      elsewhere.close()
      const settings = await openSettings('Security')
      await press(settings.view, 'Sign out all other devices')
      const asked = await dialog('Sign out all other devices?')
      await user.type(asked.getByLabelText('Password'), PASSWORD)
      await press(asked, /^Sign out/)
      await settings.view.findByText('All other devices are signed out.')
      settings.close()

      sam.use()
      await wait(6 * MINUTE)
      // The background finds out by itself
      await sam.restart()
      await sam.settle()
      const again = await openPage(where)
      await again.view.findByText(
        /^This device was signed out, from another device or by a password change\./
      )
      expect(JSON.stringify(sam.storage.onDisk())).not.toContain('ciphertext')
      await signIn(again, { login })
      await expectOpen(again, 0)
    }
  )
})

it('An open page in Firefox notices that it was signed out elsewhere', async () => {
  ;(await createAccount('library', { login })).close()
  const firefox = await openBrowser('firefox')
  const page = await openPage('library')
  await signIn(page, { login })
  await expectOpen(page, 0)

  sam.use()
  const settings = await openSettings('Security')
  await press(settings.view, 'Sign out all other devices')
  const asked = await dialog('Sign out all other devices?')
  await fill(asked, 'Password', PASSWORD)
  await press(asked, /^Sign out/)
  await settings.view.findByText('All other devices are signed out.')
  settings.close()

  firefox.use()
  await wait(6 * MINUTE)
  await runBackground()
  await page.view.findByText(
    /^This device was signed out, from another device or by a password change\./
  )
  expect(JSON.stringify(firefox.storage.onDisk())).not.toContain('ciphertext')
})
