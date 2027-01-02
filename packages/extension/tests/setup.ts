import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import {
  installChromeStorageMock,
  resetChromeStorage
} from './helpers/chrome-storage'
import { installLocks } from './helpers/locks'

installChromeStorageMock()
beforeEach(installLocks)

// happy-dom follows a link when it, or a button in front of it, is clicked
if (typeof window !== 'undefined') window.open = () => null

afterEach(() => {
  resetChromeStorage()
  vi.clearAllMocks()
})
