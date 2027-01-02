import { waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser, type Page } from './support/browser'
import { server } from './support/server'
import {
  accountsOnServer,
  addBookmark,
  answer,
  createAccount,
  dialog,
  expectClosed,
  expectListed,
  expectMessage,
  expectNeverSent,
  expectOpen,
  fill,
  logOut,
  MINUTE,
  NEW_PASSWORD,
  onAnotherDevice,
  openPage,
  openSettings,
  PASSWORD,
  press,
  setPin,
  signIn,
  signUp,
  switchTo,
  titles,
  unlock,
  user,
  wait
} from './support/steps'

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
  const library = await createAccount('library', { login })
  await addBookmark(library, { title: 'Sourdough' })
  library.close()
})

const userRow = async () =>
  (
    await server.rows<{ auth_scheme: number; user_id: string }>(
      'SELECT * FROM users WHERE login = ?',
      login
    )
  )[0]

const inLibrary = async () => {
  const library = await openPage('library')
  await expectOpen(library)
  return library
}

describe('Changing the password', () => {
  async function openForm(
    settings: Page,
    {
      current = PASSWORD,
      next = NEW_PASSWORD,
      again = next
    }: { current?: string; next?: string; again?: string } = {}
  ) {
    await press(settings.view, 'Change password')
    const form = await dialog('Change password')
    await fill(form, 'Current password', current)
    await fill(form, 'New password', next)
    await fill(form, 'Confirm new password', again)
    return form
  }

  /** The new password opens the bookmarks on a new device, and the old does not */
  async function expectOnlyNewPassword() {
    await openBrowser()
    const page = await openPage('library')
    await signIn(page, { login, password: PASSWORD })
    await page.view.findByRole('alert')
    expect(page.element).not.toHaveTextContent('Sourdough')
    await signIn(page, { login, password: NEW_PASSWORD })
    await expectListed(page, 'Sourdough')
    return page
  }

  it('makes a new vault key, and signs the other devices out', async () => {
    const laptop = await onAnotherDevice({ login })
    await switchTo(sam)
    const keyOf = () =>
      (sam.storage.inMemory().keystore as { mak?: string } | undefined)?.mak ??
      JSON.stringify(sam.storage.inMemory())
    const oldKey = keyOf()
    const settings = await openSettings('Security')
    const form = await openForm(settings)
    await press(form, 'Change password')
    await expectClosed()
    await expectMessage(
      'Password changed. Sign in again on your other devices.'
    )
    expect(keyOf()).not.toBe(oldKey)
    settings.close()

    // Goes on here as if nothing happened
    const library = await inLibrary()
    await addBookmark(library, { title: 'Chess' })
    library.close()
    expectNeverSent(PASSWORD, NEW_PASSWORD)

    laptop.close()
    laptop.browser.use()
    await laptop.browser.restart()
    await laptop.browser.settle()
    const again = await openPage('library')
    await again.view.findByText(
      /^This device was signed out, from another device/
    )
    again.close()

    const page = await expectOnlyNewPassword()
    await expectListed(page, 'Sourdough', 'Chess')
  })

  it('says so when the vault key stays the same, with an older server', async () => {
    sam.trouble(
      'GET /vault/keys',
      { status: 404, body: { error: 'Not found' } },
      Infinity
    )
    const settings = await openSettings('Security')
    await press(await openForm(settings), 'Change password')
    await expectMessage(/The key of your vault stays the same/)
    await expectClosed()
    settings.close()
    await expectListed(await inLibrary(), 'Sourdough')
    await expectOnlyNewPassword()
  })

  it('refuses a wrong current password and a bad new one, and nothing changes', async () => {
    const settings = await openSettings('Security')
    const form = await openForm(settings, { next: 'short' })
    await press(form, 'Change password')
    expect(form.getByLabelText('New password')).toBeInvalid()
    await fill(form, 'New password', NEW_PASSWORD)
    await fill(form, 'Confirm new password', 'something else')
    await press(form, 'Change password')
    expect(form.getByLabelText('Confirm new password')).toBeInvalid()

    await fill(form, 'Confirm new password', NEW_PASSWORD)
    await fill(form, 'Current password', 'not the password')
    await press(form, 'Change password')
    await form.findByText(/^Wrong current password\./)
    await fill(form, 'Current password', PASSWORD)
    await press(form, 'Cancel')
    await answer('Discard your changes?', 'Discard')
    settings.close()
    await onAnotherDevice({ login, password: PASSWORD })
  })

  it('removes the PIN, which opened the old key', async () => {
    await setPin()
    const settings = await openSettings('Security')
    await press(await openForm(settings), 'Change password')
    await expectMessage(/Your PIN was removed: set a new one here\./)
    await waitFor(() =>
      expect(
        settings.view.getByLabelText('Use PIN code (6 digits)')
      ).not.toBeChecked()
    )
    settings.close()
    await sam.restart()
    const page = await openPage('library')
    await unlock(page, NEW_PASSWORD)
    await expectListed(page, 'Sourdough')
  })

  it('while another device saves, keeps what both did', async () => {
    const laptop = await onAnotherDevice({ login })
    await addBookmark(laptop, { title: 'Maps' })
    laptop.close()
    await switchTo(sam)
    const settings = await openSettings('Security')
    await press(await openForm(settings), 'Change password')
    await expectMessage(/^Password changed\./)
    settings.close()
    await expectListed(await inLibrary(), 'Sourdough', 'Maps')
  })

  it('without an answer, tells to sign in with the new password', async () => {
    const settings = await openSettings('Security')
    const form = await openForm(settings)
    sam.trouble('POST /auth/rekey', 'lost')
    await press(form, 'Change password')
    await form.findByText(/^No answer from the server\./)
    settings.close()
    await expectOnlyNewPassword()
  })

  it('without a connection, changes nothing, and can be tried again', async () => {
    const settings = await openSettings('Security')
    const form = await openForm(settings)
    sam.setOnline(false)
    await press(form, 'Change password')
    await form.findByText(/so nothing was changed/)
    sam.setOnline(true)
    await press(form, 'Change password')
    await expectMessage(/^Password changed\./)
    await expectClosed()
  })
})

describe('An account from before login keys', () => {
  it('is switched when signing in, and the password is not sent after that', async () => {
    await server.makeOlder(login, PASSWORD)
    expect((await userRow()).auth_scheme).toBe(1)
    const page = await onAnotherDevice({ login })
    await expectListed(page, 'Sourdough')
    await waitFor(async () => expect((await userRow()).auth_scheme).toBe(2))

    await page.browser.settle()
    await logOut(page)
    page.browser.requests = []
    await signIn(page, { login })
    await expectListed(page, 'Sourdough')
    expectNeverSent(PASSWORD)
  })

  it('a wrong password does not open or switch it', async () => {
    await server.makeOlder(login, PASSWORD)
    await openBrowser()
    const page = await openPage('popup')
    await signIn(page, { login, password: 'not the password' })
    await page.view.findByRole('alert')
    expect((await userRow()).auth_scheme).toBe(1)
  })
})

describe('The devices that are signed in', () => {
  it('are listed, and one can be signed out with the password', async () => {
    const firefox = await openBrowser('firefox')
    const other = await openPage('library')
    await signIn(other, { login })
    await expectOpen(other, 1)
    other.close()

    await switchTo(sam)
    const settings = await openSettings('Security')
    const here = (await settings.view.findByText('Chrome on Linux')).closest(
      'li'
    )!
    expect(here).toHaveTextContent('This device')
    await settings.view.findByText('Firefox on Windows')
    await press(settings.view, 'Sign out Firefox on Windows')
    const question = await dialog('Sign out Firefox on Windows?')
    await fill(question, 'Password', 'not the password')
    await press(question, 'Sign out')
    await question.findByText('Wrong password. No device was signed out.')
    await fill(question, 'Password', PASSWORD)
    await press(question, 'Sign out')
    await expectMessage('Firefox on Windows is signed out.')
    await waitFor(() =>
      expect(settings.view.queryByText('Firefox on Windows')).toBeNull()
    )
    settings.close()

    firefox.use()
    await firefox.restart()
    await firefox.settle()
    const page = await openPage('library')
    await page.view.findByText(
      /^This device was signed out, from another device/
    )
  })

  it('says to wait after too many wrong passwords, and then works', async () => {
    await onAnotherDevice({ login })
    await switchTo(sam)
    const settings = await openSettings('Security')
    await press(settings.view, 'Sign out all other devices')
    const question = await dialog('Sign out all other devices?')
    for (let attempt = 1; attempt <= 5; attempt++) {
      await fill(question, 'Password', `wrong ${attempt}`)
      await press(question, 'Sign out all')
      await question.findByText('Wrong password. No device was signed out.')
    }
    await fill(question, 'Password', PASSWORD)
    await press(question, 'Sign out all')
    await question.findByText(/^Too many attempts\. No device was signed out\./)
    await wait(MINUTE)
    await press(question, 'Sign out all')
    await expectMessage('All other devices are signed out.')
  })
})

describe('Deleting the account', () => {
  async function askToDelete(password = PASSWORD) {
    const settings = await openSettings('Security')
    await press(settings.view, 'Delete account')
    const form = await dialog('Delete account')
    expect(form.getByRole('button', { name: 'Delete account' })).toBeDisabled()
    await fill(form, 'Password', password)
    await user.click(
      form.getByLabelText('I understand that my vault will be lost')
    )
    return { form, settings }
  }

  /** How many rows the server has of this account, by table */
  async function rowsOf(userId: string, vaultId: string) {
    const count = async (table: string, column: string, id: string) =>
      (await server.rows(`SELECT 1 FROM ${table} WHERE ${column} = ?`, id))
        .length
    return {
      users: await count('users', 'user_id', userId),
      sessions: await count('sessions', 'user_id', userId),
      pins: await count('device_pins', 'user_id', userId),
      vaults: await count('vaults', 'user_id', userId),
      manifests: await count('manifests', 'vault_id', vaultId),
      history: await count('manifest_history', 'vault_id', vaultId)
    }
  }

  it('leaves nothing on the server or here, and the login is free again', async () => {
    await setPin()
    const { user_id } = await userRow()
    const [{ vault_id }] = await server.rows<{ vault_id: string }>(
      'SELECT vault_id FROM vaults WHERE user_id = ?',
      user_id
    )
    // So that finding nothing afterwards means something
    expect(Object.values(await rowsOf(user_id, vault_id))).not.toContain(0)
    const { form, settings } = await askToDelete()
    await press(form, 'Export bookmarks')
    await waitFor(() => expect(sam.downloads).toHaveLength(1))
    expect(await sam.downloads[0].content.text()).toContain('Sourdough')
    await press(form, 'Delete account')
    await settings.view.findByText(
      /^This account was deleted, and its data was removed/
    )
    settings.close()

    expect(await accountsOnServer()).not.toContain(login)
    expect(await rowsOf(user_id, vault_id)).toEqual({
      users: 0,
      sessions: 0,
      pins: 0,
      vaults: 0,
      manifests: 0,
      history: 0
    })
    expect(JSON.stringify(sam.storage.onDisk())).not.toContain(user_id)

    const page = await openPage('popup')
    await signUp(page, { login, password: NEW_PASSWORD })
    await expectOpen(page)
    page.close()
    const library = await inLibrary()
    await library.view.findByText('No bookmarks yet')
    expect(titles(library)).toEqual([])
  })

  it('closes it on the other device too, with its PIN', async () => {
    const laptop = await onAnotherDevice({ login })
    laptop.close()
    await setPin()
    await switchTo(sam)
    const { form, settings } = await askToDelete()
    await press(form, 'Delete account')
    await settings.view.findByText(/^This account was deleted/)
    settings.close()

    laptop.browser.use()
    await laptop.browser.restart()
    await laptop.browser.settle()
    const page = await openPage('popup')
    await page.view.findByText(/^This account was deleted/)
    expect(page.view.queryByLabelText('PIN digit 1 of 6')).toBeNull()
    expect(JSON.stringify(laptop.browser.storage.onDisk())).not.toContain(
      'ciphertext'
    )
  })

  it('needs the right password, and a mistake deletes nothing', async () => {
    const { form, settings } = await askToDelete('not the password')
    await press(form, 'Delete account')
    await form.findByText('Wrong password. Nothing was deleted.')
    settings.close()
    await expectListed(await inLibrary(), 'Sourdough')
    expect(await accountsOnServer()).toContain(login)
  })

  it('without an answer, trying again finds out that it is gone', async () => {
    const { form, settings } = await askToDelete()
    sam.trouble('POST /auth/delete', 'lost')
    await press(form, 'Delete account')
    await form.findByText(/^The server did not confirm the deletion/)
    expect(await accountsOnServer()).not.toContain(login)
    await press(form, 'Delete account')
    await settings.view.findByText(/^This account was deleted/)
  })
})
