import './helpers/chrome-storage'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { resetChromeStorage } from './helpers/chrome-storage'

/** navigator.locks: like the real ones, a lock taken twice inside itself hangs */
beforeEach(() => {
  const tails = new Map<string, Promise<unknown>>()
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: <T>(name: string, callback: () => Promise<T>): Promise<T> => {
        const result = (tails.get(name) ?? Promise.resolve()).then(callback)
        tails.set(
          name,
          result.catch(() => {})
        )
        return result
      }
    }
  })
})

afterEach(() => {
  resetChromeStorage()
  vi.clearAllMocks()
})
