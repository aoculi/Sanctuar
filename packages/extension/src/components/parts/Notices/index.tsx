import { TriangleAlert } from 'lucide-react'
import { ReactNode, useMemo } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useLogout } from '@/components/hooks/useLogout'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem } from '@/lib/storage'
import { openExtensionPage } from '@/lib/tabs'
import { lockVault } from '@/lib/vaultLock'
import { getVaultFullness } from '@/lib/vaultSize'

import Button from '@/components/ui/Button'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

/** A message across the top of the page or popup */
export function Notice({
  children,
  actions
}: {
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className={styles.component} role='alert'>
      <TriangleAlert size={16} className={styles.icon} />
      {/* Text cuts words anywhere by default */}
      <Text
        size='2'
        weight='regular'
        color='text'
        style={{ wordBreak: 'break-word' }}
      >
        {children}
      </Text>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  )
}

/** Warns before saves start failing because the vault is over its limit */
export function VaultSizeNotice() {
  const { manifest } = useManifest()
  const fullness = useMemo(
    () => (manifest ? getVaultFullness(manifest) : null),
    [manifest]
  )
  if (fullness === null) return null

  return (
    <Notice>
      Your vault is {fullness}% full. At 100%, changes can no longer be saved:
      delete some bookmarks to make room.
    </Notice>
  )
}

/**
 * The vault is open, but the server does not know the session: nothing can be
 * saved, and this device may hold the last copy. See lib/sessionEnd.
 */
export function UnknownSessionNotice({
  where
}: {
  where: 'popup' | 'library'
}) {
  const { session } = useAuthSession()
  if (!session.unknownToServer) return null
  return where === 'popup' ? <PopupNotice /> : <LibraryNotice />
}

const UNKNOWN_SESSION =
  'The server does not know this session, so changes cannot be saved. Your bookmarks are still on this device.'

/** The popup closes too easily to export from it */
function PopupNotice() {
  return (
    <Notice
      actions={
        <Button size='sm' onClick={() => openExtensionPage('app')}>
          Export…
        </Button>
      }
    >
      {UNKNOWN_SESSION} Export them before you sign in again.
    </Notice>
  )
}

function LibraryNotice() {
  const { handleExport, isExporting } = useBookmarkExport()
  const { logOut, logoutDialog } = useLogout()

  // Locks only: signing in replaces the copy if the server has all of it
  const signInAgain = async () => {
    if (await getStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)) await lockVault()
    // There was no room on disk: locking would lose what is open
    else logOut()
  }

  return (
    <Notice
      actions={
        <>
          <Button size='sm' onClick={handleExport} disabled={isExporting}>
            Export bookmarks
          </Button>
          <Button size='sm' variant='ghost' color='light' onClick={signInAgain}>
            Sign in again
          </Button>
        </>
      }
    >
      {UNKNOWN_SESSION} Export them before you sign in again. The file has their
      titles, addresses, dates and collections. It leaves out the rest, such as
      notes, descriptions and tags. It is not encrypted.
      {logoutDialog}
    </Notice>
  )
}
