import { fetchRefreshToken, fetchSession } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import { getStorageItem, setStorageItem } from '@/lib/storage'

/** Renew a token that expires sooner than this */
const REFRESH_THRESHOLD_MS = 5 * 60 * 1000

/**
 * Chrome stops an idle background, and starts it again when the user changes
 * tabs, for example. Without this limit, the server would see when the user is
 * browsing. A little under the interval of the background, so that none of its
 * checks is skipped.
 */
const MIN_CHECK_INTERVAL_MS = 4 * 60 * 1000

/**
 * Run by the background every few minutes and when it starts: keeps the session alive, and lets an
 * idle device notice that it was signed out from elsewhere. Without this it only
 * would when something is saved or the token runs out, up to an hour later.
 *
 * The API client does the signing out. Any other failure changes nothing.
 */
export async function checkSession(): Promise<void> {
  try {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!session?.token || !session.expiresAt) return

    if (session.expiresAt - Date.now() <= REFRESH_THRESHOLD_MS) {
      await storeRefreshedToken(session.token, await fetchRefreshToken())
    } else {
      const lastCheck = await getStorageItem<number>(
        STORAGE_KEYS.LAST_SESSION_CHECK
      )
      // abs: the clock may have been set back
      if (Math.abs(Date.now() - (lastCheck ?? 0)) < MIN_CHECK_INTERVAL_MS) {
        return
      }
      await setStorageItem(STORAGE_KEYS.LAST_SESSION_CHECK, Date.now())
      await fetchSession()
    }
  } catch (error) {
    console.warn(
      '[Background] Session check failed:',
      (error as ApiError).message
    )
  }
}
