import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'

import { installClock, removeClock } from '../../../../api/tests/journeys/clock'
import { closeAllBrowsers } from './browser'
import { startServer, stopServer } from './server'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

// The entry points do not give their root to anyone, and a page must close
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  const createRoot: typeof actual.createRoot = (...args) => {
    const root = actual.createRoot(...args)
    globalThis.createdRoots.push(root)
    return root
  }
  return { ...actual, createRoot, default: { ...actual, createRoot } }
})

/** What a user would read, and not the HTML */
const textOn = (element: Element) =>
  [...element.querySelectorAll('*')]
    .flatMap((node) => [
      ...[...node.childNodes]
        .filter(({ nodeType }) => nodeType === Node.TEXT_NODE)
        .map(({ textContent }) => textContent?.trim()),
      node.getAttribute('aria-label') && `[${node.getAttribute('aria-label')}]`,
      node.matches('input') && `<${(node as HTMLInputElement).value}>`
    ])
    .filter(Boolean)
    .join(' | ')

configure({
  // Screens wait for real encryption and a real server
  asyncUtilTimeout: 5_000,
  getElementError: (message) => {
    const error = new Error(
      `${message?.split('\n')[0]}\n\nOn the screen: ${textOn(document.body)}`
    )
    error.name = 'NotOnTheScreen'
    return error
  }
})

beforeAll(startServer)
afterAll(stopServer)

beforeEach(() => {
  // As in a browser: nothing is waited for on behalf of the test, which looks for
  // what appears on the screen
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false
  installClock()
})

afterEach(() => {
  closeAllBrowsers()
  removeClock()
  document.body.replaceChildren()
})
