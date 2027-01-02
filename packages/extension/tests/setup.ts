import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import {
  installChromeStorageMock,
  resetChromeStorage
} from './helpers/chrome-storage'
import { takeUnexpectedErrors, watchConsole } from './helpers/console'
import { installLocks } from './helpers/locks'

// Real Argon2id, but fast. `vi.unmock` it to test the real cost
vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('./helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

installChromeStorageMock()
beforeEach(installLocks)
beforeEach(watchConsole)

// happy-dom follows a link when it, or a button in front of it, is clicked
if (typeof window !== 'undefined') window.open = () => null

afterEach(() => {
  resetChromeStorage()
  vi.clearAllMocks()
  expect(takeUnexpectedErrors(), 'errors in the console').toEqual([])
})
