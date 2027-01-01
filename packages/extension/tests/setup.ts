import './helpers/chrome-storage'
import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { resetChromeStorage } from './helpers/chrome-storage'

afterEach(() => {
  resetChromeStorage()
  vi.clearAllMocks()
})
