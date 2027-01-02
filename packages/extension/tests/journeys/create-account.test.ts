import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser } from './support/browser'
import { server } from './support/server'
import {
  accountsOnServer,
  createAccount,
  expectNeverSent,
  expectOpen,
  openPage,
  press,
  MINUTE,
  PASSWORD,
  signIn,
  signUp,
  user,
  wait,
  WHERE
} from './support/steps'

const ACCOUNT_CREATED = /^Your account was created\. /
const SECOND_FORM = 'Already have an account? Sign in'

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  // The database is the one of the whole file
  login = `sam${++number}@example.com`
})

const isOnServer = async () => (await accountsOnServer()).includes(login)
const vaultsOnServer = () =>
  server.rows(
    `SELECT manifests.version FROM manifests
     JOIN vaults USING (vault_id) JOIN users USING (user_id) WHERE login = ?`,
    login
  )

describe.each(WHERE)('Creating an account in the %s', (where) => {
  it('opens an empty vault, and the password stays on this device', async () => {
    const page = await openPage(where)
    await signUp(page, { login })
    await expectOpen(page, 0)

    expect(await vaultsOnServer()).toEqual([{ version: 1 }])
    expectNeverSent(PASSWORD)

    // The other page is open too, without signing in again
    await expectOpen(
      await openPage(where === 'popup' ? 'library' : 'popup'),
      0
    )
  })

  it('works right after four wrong sign-ins', async () => {
    const page = await openPage(where)
    for (let i = 0; i < 4; i++) {
      await signIn(page, { login })
      await page.view.findByText('Invalid credentials')
      await sam.settle()
    }
    await signUp(page, { login })
    await expectOpen(page, 0)
  })

  it('says how long to wait after too many tries, and then works', async () => {
    const page = await openPage(where)
    for (let i = 0; i < 5; i++) {
      await signIn(page, { login })
      await page.view.findByText('Invalid credentials')
      await sam.settle()
    }
    await signUp(page, { login })
    await page.view.findByText(/^Too many tries\. Try again in \d+ seconds\.$/)
    expect(await isOnServer()).toBe(false)

    await wait(MINUTE)
    // What was typed is still there
    await press(page.view, 'Create Account')
    await expectOpen(page, 0)
  })

  it('says that the login is taken, and the account of the other stays as it is', async () => {
    await createAccount(where, { login })

    await openBrowser()
    const page = await openPage(where)
    await signUp(page, { login, password: 'another password' })
    await page.view.findByText(
      'Already registered. If this is you, sign in instead.'
    )

    await press(page.view, SECOND_FORM)
    await signIn(page, { login, password: 'another password' })
    await page.view.findByText('Invalid credentials')
    await signIn(page, { login })
    await expectOpen(page, 0)
  })

  it.each([
    ['a short login', { login: 'ab' }, 'Use at least 3 characters'],
    ['a short password', { password: 'short' }, 'Use at least 8 characters'],
    [
      'a password that is too long',
      { password: 'x'.repeat(129) },
      'Use at most 128 characters'
    ],
    ['no password', { password: '' }, 'Enter a password'],
    ['two different passwords', { confirm: 'x' }, "The passwords don't match"],
    ['only one password', { confirm: '' }, 'Type the password again']
  ])('refuses %s, without asking the server', async (_what, form, message) => {
    const page = await openPage(where)
    await signUp(page, { login, ...form })
    await page.view.findByText(message)
    expect(sam.sent('POST /auth/register')).toEqual([])
  })

  it('makes one account from a double click', async () => {
    const page = await openPage(where)
    sam.trouble('POST /auth/prelogin', 'slow')
    await signUp(page, { login })
    const button = page.view.getByRole('button', { name: /Authenticating/ })
    await user.dblClick(button)
    sam.release()
    await expectOpen(page, 0)
    expect(sam.sent('POST /auth/register')).toHaveLength(1)
  })
})

describe.each(WHERE)('Losing the connection in the %s', (where) => {
  it.each(['POST /auth/prelogin', 'POST /auth/register'])(
    'before the account exists (%s) only needs another try',
    async (request) => {
      const page = await openPage(where)
      sam.trouble(request, 'offline')
      await signUp(page, { login })
      await page.view.findByText(/^Unable to reach the server/)
      expect(await isOnServer()).toBe(false)

      await press(page.view, 'Create Account')
      await expectOpen(page, 0)
    }
  )

  it('just when the account was made leads to signing in', async () => {
    const page = await openPage(where)
    sam.trouble('POST /auth/register', 'lost')
    await signUp(page, { login })
    await page.view.findByText(/^Unable to reach the server/)

    await press(page.view, 'Create Account')
    await page.view.findByText(
      'Already registered. If this is you, sign in instead.'
    )
    await press(page.view, SECOND_FORM)
    await signIn(page, { login })
    await expectOpen(page, 0)
  })

  it.each([
    ['GET /vault', 'offline'],
    ['POST /user/wmk', 'offline'],
    ['POST /user/wmk', 'lost'],
    ['PUT /vault/manifest', 'offline'],
    ['PUT /vault/manifest', 'lost']
  ] as const)(
    'once the account exists (%s, %s) shows the sign-in form, which completes it',
    async (request, how) => {
      const page = await openPage(where)
      sam.trouble(request, how)
      await signUp(page, { login })
      await page.view.findByText(ACCOUNT_CREATED)
      await page.view.findByRole('heading', { name: 'Sign In' })

      await signIn(page, { login })
      await expectOpen(page, 0)
      expect(page.view.queryByText(ACCOUNT_CREATED)).toBeNull()
      expect(await vaultsOnServer()).toEqual([{ version: 1 }])
    }
  )
})

it('An account that was only half made is completed by signing in on another device', async () => {
  const page = await openPage('popup')
  sam.trouble('POST /user/wmk', 'offline')
  await signUp(page, { login })
  await page.view.findByText(ACCOUNT_CREATED)
  expect(await vaultsOnServer()).toEqual([])

  await openBrowser('firefox')
  const elsewhere = await openPage('library')
  await signIn(elsewhere, { login })
  await expectOpen(elsewhere, 0)
  expect(await vaultsOnServer()).toEqual([{ version: 1 }])

  // And the first device then opens that vault, not one of its own
  sam.use()
  await signIn(page, { login })
  await expectOpen(page)
  expect(await vaultsOnServer()).toEqual([{ version: 1 }])
})
