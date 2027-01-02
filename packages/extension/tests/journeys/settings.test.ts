import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser } from './support/browser'
import { server } from './support/server'
import {
  addBookmark,
  createAccount,
  dialog,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  openPage,
  openSettings,
  PIN,
  press,
  select,
  setPin,
  signUp,
  typePin,
  user
} from './support/steps'

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
})

describe('The address of the server', () => {
  const typeAddress = async (
    settings: Awaited<ReturnType<typeof openSettings>>,
    address: string
  ) => {
    const field = await settings.view.findByPlaceholderText(
      'http://127.0.0.1:3500'
    )
    await user.clear(field)
    await user.type(field, address)
  }

  it('can be tested and changed before there is an account', async () => {
    const real = `http://127.0.0.1:${server.port}`
    const settings = await openSettings('API')
    await typeAddress(settings, 'http://127.0.0.1:11')
    await press(settings.view, 'Test')
    await settings.view.findByText('Unable to reach server')
    await press(settings.view, 'Save')
    await waitFor(() =>
      expect(sam.storage.onDisk().api_url).toBe('http://127.0.0.1:11')
    )
    const popup = await openPage('popup')
    await signUp(popup, { login })
    await popup.view.findByText(/^Unable to reach the server/)
    popup.close()

    await typeAddress(settings, real)
    await press(settings.view, 'Test')
    await settings.view.findByText('Connection successful')
    await press(settings.view, 'Save')
    await waitFor(() => expect(sam.storage.onDisk().api_url).toBe(real))
    settings.close()
    await createAccount('popup', { login })
  })

  it('warns about a connection that others can read', async () => {
    const settings = await openSettings('API')
    await typeAddress(settings, 'http://sanctuar.example')
    await settings.view.findByText(/^This connection is not encrypted/)
    await typeAddress(settings, 'https://sanctuar.example')
    await waitFor(() =>
      expect(
        settings.view.queryByText(/^This connection is not encrypted/)
      ).toBeNull()
    )
  })

  it('is the only setting before signing in', async () => {
    const settings = await openSettings('API')
    for (const name of ['Security', 'Popup', 'History', 'Import', 'Export']) {
      expect(settings.view.getByRole('tab', { name })).toBeDisabled()
    }
  })
})

it('Hidden bookmarks ask for the PIN, when there is one', async () => {
  const library = await createAccount('library', { login })
  await addBookmark(
    library,
    { title: 'Sourdough' },
    { title: 'Present for Kim' }
  )
  await select(library, 'Present for Kim')
  await press(library.view, 'Hide')
  await expectMessage('1 bookmark hidden')
  library.close()
  await setPin()

  const page = await openPage('library')
  await expectOpen(page)
  await expectList(page, ['Sourdough'])
  await user.click(await page.view.findByTitle('Show hidden items'))
  const question = await dialog('Verify PIN')
  await typePin(question, '000000')
  await question.findByText('Invalid PIN')
  expect(page.element).not.toHaveTextContent('Present for Kim')
  await typePin(question, PIN)
  await expectListed(page, 'Sourdough', 'Present for Kim')
})

it('The dark and the light theme are remembered', async () => {
  const library = await createAccount('library', { login })
  const before = library.view.getByTitle(/^Switch to (light|dark) theme$/).title
  await user.click(library.view.getByTitle(before))
  await waitFor(() => expect(library.view.queryByTitle(before)).toBeNull())
  const after = library.view.getByTitle(/^Switch to (light|dark) theme$/).title
  library.close()
  const again = await openPage('library')
  await again.view.findByTitle(after)
  expect(screen.queryByTitle(before)).toBeNull()
})
