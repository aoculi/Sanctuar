import { describe, expect, it } from 'vitest'
import { resolveAuthRoute } from '@/lib/authRouting'
import { bootstrapAuthSession } from '@/lib/sessionBootstrap'
import {
  calculateUnlockState,
  checkAndApplyAutoLock
} from '@/components/hooks/providers/useUnlockStateProvider'
import { seedChromeStorage } from '../helpers/chrome-storage'
import {
  TEST_USER_ID,
  makeKeystore,
  makePinStore,
  makeSession
} from '../helpers/fixtures'
import { getPinStoreKey } from '@/lib/constants'
import { STORAGE_KEYS } from '@/lib/constants'

/**
 * Simulates: logged in + PIN configured → computer off → reopen popup.
 */
describe('cold start after long idle', () => {
  const now = Date.now()

  it('shows PIN route with session kept after expired token + 401 when PIN exists', async () => {
    const session = makeSession({
      expiresAt: now - 60_000,
      createdAt: now - 25 * 60 * 1000
    })
    const pinStore = makePinStore()

    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: session,
      [getPinStoreKey(TEST_USER_ID)]: pinStore,
      [`settings:${TEST_USER_ID}`]: {
        showHiddenBookmarks: false,
        autoLockTimeout: '20min',
        useCodePin: true,
        theme: 'dark'
      },
      [STORAGE_KEYS.KEYSTORE]: makeKeystore()
    })

    const auth = await bootstrapAuthSession({
      storedSession: session,
      now,
      minRefreshIntervalMs: 2 * 60 * 1000,
      fetchRefreshToken: async () => {
        throw { status: 401 }
      },
      getPinStore: async () => pinStore
    })

    expect(auth.isAuthenticated).toBe(true)

    await checkAndApplyAutoLock()

    const unlock = await calculateUnlockState(true, session)
    expect(unlock.state).toBe('locked')
    expect(unlock.canUnlockWithPin).toBe(true)

    const route = resolveAuthRoute({
      isAuthenticated: true,
      unlockState: unlock.state,
      canUnlockWithPin: unlock.canUnlockWithPin,
      currentRoute: '/login',
      initialUserId: TEST_USER_ID,
      sessionUserId: TEST_USER_ID
    })

    expect(route).toEqual({ type: 'navigate', route: '/pin-unlock' })
  })
})
