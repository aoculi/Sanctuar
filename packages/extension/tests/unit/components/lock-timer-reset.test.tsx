import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLockTimerReset } from '@/components/hooks/useLockTimerReset'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem } from '@/lib/storage'
import { clearVaultStorage } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { makeSession } from '../../helpers/fixtures'

// Like the real one, which needs the token to tell the server
const logout = async () => {
  await getStorageItem(STORAGE_KEYS.SESSION)
  await clearVaultStorage()
}

function Page() {
  useLockTimerReset()
  return (
    <>
      <button onClick={logout}>Logout</button>
      <button>Other</button>
    </>
  )
}

const click = async (name: string) => {
  fireEvent.click(screen.getByText(name))
  await act(() => vi.advanceTimersByTimeAsync(5000))
}
const session = () =>
  getChromeStorageSnapshot()[STORAGE_KEYS.SESSION] as
    | { createdAt: number }
    | undefined

describe('useLockTimerReset', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    seedChromeStorage({ [STORAGE_KEYS.SESSION]: makeSession({ createdAt: 1 }) })
  })
  afterEach(() => vi.useRealTimers())

  it('restarts the auto-lock timer when the user does something', async () => {
    render(<Page />)
    await click('Other')
    expect(session()?.createdAt).toBeGreaterThan(1)
  })

  it('does not bring the session back when that was a logout', async () => {
    render(<Page />)
    await click('Logout')
    expect(session()).toBeUndefined()
  })
})
