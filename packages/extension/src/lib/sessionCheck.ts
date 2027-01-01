import { fetchRefreshToken, fetchSession } from '@/api/auth-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import { getStorageItem } from '@/lib/storage'

/** Renew a token that expires sooner than this */
const REFRESH_THRESHOLD_MS = 5 * 60 * 1000

/**
 * Run by the background every few minutes: keeps the session alive, and lets an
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
      await fetchSession()
    }
  } catch (error) {
    console.warn(
      '[Background] Session check failed:',
      (error as ApiError).message
    )
  }
}
