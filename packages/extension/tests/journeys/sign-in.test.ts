import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser } from './support/browser'
import { server } from './support/server'
import {
  createAccount,
  DAY,
  dialog,
  expectNeverSent,
  expectOpen,
  fill,
  HOUR,
  MINUTE,
  openPage,
  openSettings,
  PASSWORD,
  press,
  SECOND,
  signIn,
  user,
  wait,
  WHERE,
  type Where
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

const logOut = async (where: Where, page: Awaited<ReturnType<typeof openPage>>) => {
  if (where === 'popup') {
    await press(page.view, 'Menu')
    await user.click(await page.view.findByText('Logout'))
  } else {
    await press(page.view, 'Main menu')
    await user.click(await page.view.findByText('Sign out'))
  }
}

describe.each(WHERE)('Signing in and out in the %s', (where) => {
  it('opens the same vault again, and leaves nothing behind in between', async () => {
    const page = await createAccount(where, { login })
    await logOut(where, page)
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
    await logOut(where, page)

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
    await page.view.findByText(/^Too many tries\. Try again in \d+ seconds\.$/)

    await wait(30 * SECOND)
    await press(page.view, 'Unlock Vault')
    await page.view.findByText(/^Too many tries\. Try again in (29|30) seconds\.$/)

    await wait(30 * SECOND)
    await press(page.view, 'Unlock Vault')
    await expectOpen(page, 0)
  })

  it('logs out at once without a connection', async () => {
    const page = await createAccount(where, { login })
    sam.setOnline(false)
    await logOut(where, page)
    await page.view.findByRole('heading', { name: 'Sign In' })
    expect(Object.keys(sam.storage.inMemory())).toEqual([])
    expect(JSON.stringify(sam.storage.onDisk())).not.toContain('ciphertext')

    await signIn(page, { login })
    await page.view.findByText(/^Unable to reach the server/)
    sam.setOnline(true)
    await press(page.view, 'Unlock Vault')
    await expectOpen(page, 0)
  })

  it('logging out closes the vault in the other page too', async () => {
    const page = await createAccount(where, { login })
    const other = await openPage(where === 'popup' ? 'library' : 'popup')
    await expectOpen(other)
    await logOut(where, page)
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
      await page.view.findByText('Your bookmarks are still here')
      await press(page.view, 'Sign in again')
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
      expect(page.isOpen).toBe(false)
      expect(JSON.stringify(sam.storage.onDisk())).not.toContain('ciphertext')
      await signIn(again, { login })
      await expectOpen(again, 0)
    }
  )
})
