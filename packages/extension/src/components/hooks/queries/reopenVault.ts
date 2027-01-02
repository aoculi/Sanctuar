/**
 * What unlocking with a PIN and with the password have in common: this device is
 * still signed in, and has an encrypted copy of the vault.
 */

import { fetchRefreshToken } from '@/api/auth-api'
import { fetchVaultManifest } from '@/api/vault-api'
import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { saveManifestData } from '@/components/hooks/providers/useManifestProvider'
import type { ApiError } from '@/lib/api'
import { STORAGE_KEYS } from '@/lib/constants'
import { openVaultData, type OpenedVault } from '@/lib/localCopy'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import { getSessionEnd, isUnexplainedRefusal } from '@/lib/sessionEnd'
import { getStorageItem } from '@/lib/storage'
import { lockVault } from '@/lib/vaultLock'

/**
 * The token may have expired while the browser was closed
 * @throws if the server ended the session
 */
export async function refreshExpiredToken(): Promise<void> {
  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.expiresAt || session.expiresAt - Date.now() > 60000) return
  try {
    await storeRefreshedToken(session.token, await fetchRefreshToken())
  } catch (error) {
    if (getSessionEnd(error)) throw error
    // Offline, or the server does not know the session: the unlock itself tells
    // whether it can do without the server
    console.warn('Token refresh failed, continuing:', error)
  }
}

/**
 * Open the vault once its key is there: the server's, or the copy on this device
 * @throws if neither opens. The vault is locked again then, so that no page is left
 *   with a key and nothing to show
 */
export async function loadReopenedVault(): Promise<OpenedVault> {
  try {
    let refusal: unknown
    const fromServer = await fetchVaultManifest().catch((error: ApiError) => {
      // Offline, or the server does not know the session or has lost the
      // manifest: use the encrypted one on disk
      const canUseCopy =
        error?.status === -1 ||
        error?.status === 404 ||
        isUnexplainedRefusal(error)
      if (!canUseCopy) throw error
      refusal = error
      return null
    })
    const opened = await openVaultData(fromServer)
    if (!opened.data && !opened.isServerUnreadable) throw refusal
    if (opened.data && !opened.isStored) await saveManifestData(opened.data)
    return opened
  } catch (error) {
    await lockVault().catch(() => {})
    throw error
  }
}
