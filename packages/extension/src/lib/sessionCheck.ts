import { fetchRefreshToken, fetchSession } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import { markSessionKnown } from '@/lib/sessionEnd'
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
 * Ask the server whether it knows the stored session
 * @throws ApiError if it does not, which the API client has already acted on, or
 *   Error if something else than the API answered
 */
export async function askAboutSession(userId: string): Promise<void> {
  const answer = await fetchSession()
  if (answer?.valid !== true || answer.user_id !== userId) {
    throw new Error('Not an answer of the API')
  }
}

/** The server did not know the session. If it does now, go on as before */
export async function confirmUnknownSession(): Promise<void> {
  try {
    const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
    if (!session?.unknownToServer || !session.token || !session.userId) return
    await askAboutSession(session.userId)
    // Renewing an expired token on the way has the same effect
    await markSessionKnown(session.token)
  } catch {
    // Still unknown, or out of reach
  }
}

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

    // One that the server refuses stays expired: that must not mean a request each
    // time the background starts, which would tell the server when it is used
    if (
      !session.unknownToServer &&
      session.expiresAt - Date.now() <= REFRESH_THRESHOLD_MS
    ) {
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
      if (session.unknownToServer) await confirmUnknownSession()
      else await fetchSession()
    }
  } catch (error) {
    console.warn(
      '[Background] Session check failed:',
      (error as ApiError).message
    )
  }
}
