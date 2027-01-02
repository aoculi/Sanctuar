import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useActivity } from '@/components/hooks/useActivity'
import { STORAGE_KEYS } from '@/lib/constants'
import { clearVaultStorage } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import {
  makeKeystore,
  makeSession,
  unlockedVaultStorage
} from '../../helpers/fixtures'

const MINUTE = 60 * 1000

function Page() {
  useActivity()
  return (
    <>
      <button onClick={() => clearVaultStorage()}>Logout</button>
      <input aria-label='Title' onKeyDown={(e) => e.stopPropagation()} />
    </>
  )
}

const stored = (key: string) => getChromeStorageSnapshot()[key]
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('useActivity', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    seedChromeStorage({
      ...unlockedVaultStorage(makeSession(), makeKeystore()),
      [STORAGE_KEYS.LAST_ACTIVITY]: Date.now()
    })
  })
  afterEach(() => vi.useRealTimers())

  it('counts typing, also in a field that keeps its events', async () => {
    render(<Page />)
    await wait(10 * MINUTE)
    fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'a' })
    await wait(0)
    expect(stored(STORAGE_KEYS.LAST_ACTIVITY)).toBe(Date.now())
  })

  it('does not write at each movement', async () => {
    render(<Page />)
    fireEvent.pointerMove(document.body)
    await wait(0)
    const first = stored(STORAGE_KEYS.LAST_ACTIVITY)
    await wait(5000)
    fireEvent.pointerMove(document.body)
    await wait(0)
    expect(stored(STORAGE_KEYS.LAST_ACTIVITY)).toBe(first)
    await wait(15_000)
    fireEvent.pointerMove(document.body)
    await wait(0)
    expect(stored(STORAGE_KEYS.LAST_ACTIVITY)).toBe(Date.now())
  })

  it('locks instead if the time was already over', async () => {
    render(<Page />)
    await wait(25 * MINUTE)
    fireEvent.pointerMove(document.body)
    await wait(0)
    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
    expect(stored(STORAGE_KEYS.LAST_ACTIVITY)).toBeUndefined()
  })

  it('brings nothing back when the click was a logout', async () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByText('Logout'))
    fireEvent.click(screen.getByText('Logout'))
    await wait(5000)
    expect(stored(STORAGE_KEYS.SESSION)).toBeUndefined()
    expect(stored(STORAGE_KEYS.KEYSTORE)).toBeUndefined()
    expect(stored(STORAGE_KEYS.LAST_ACTIVITY)).toBeUndefined()
  })
})
