import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import type { StoredEncryptedManifest } from '@/components/hooks/providers/useManifestProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { setupPin } from '@/lib/pin'
import type { KeystoreData } from '@/lib/unlock'

import { getChromeStorageSnapshot } from './chrome-storage'

/** What the browser holds now, in memory or on disk */
export const stored = <T>(key: string) => getChromeStorageSnapshot()[key] as T
export const session = () => stored<AuthSession>(STORAGE_KEYS.SESSION)
export const keystore = () => stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
/** The key of the open vault, or nothing if it is locked */
export const mak = () => keystore()?.mak as string | undefined
/** The encrypted copy of the vault */
export const localCopy = () =>
  stored<StoredEncryptedManifest>(STORAGE_KEYS.ENCRYPTED_MANIFEST)

/** Gives the open vault of this device a PIN */
export function addPin(pin: string) {
  const userId = session().userId!
  return setupPin(pin, keystore(), userId, userId)
}
