import { TriangleAlert } from 'lucide-react'
import { ReactNode, useMemo, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useLogout } from '@/components/hooks/useLogout'
import { EXPORT_CONTENTS } from '@/lib/bookmarkExport'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem } from '@/lib/storage'
import { openExtensionPage } from '@/lib/tabs'
import { countOf } from '@/lib/utils'
import { getRestoreError } from '@/lib/vaultHistory'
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
 * The vault on the server does not open, so nothing can be saved there. Repairing
 * it replaces nothing that anyone could use, so this does not ask first.
 */
export function UnreadableVaultNotice() {
  const { manifest, isServerUnreadable, restore } = useManifest()
  const toast = useToast()
  const [isRepairing, setIsRepairing] = useState(false)
  if (!isServerUnreadable) return null

  const repair = async () => {
    setIsRepairing(true)
    try {
      const { items } = await restore('latest')
      toast.success(
        `Your vault is repaired, with ${countOf(items.length, 'bookmark')}.`
      )
    } catch (error) {
      toast.error(getRestoreError(error))
    } finally {
      setIsRepairing(false)
    }
  }

  return (
    <Notice
      actions={
        <Button size='sm' onClick={repair} disabled={isRepairing}>
          {isRepairing ? 'Repairing...' : 'Repair'}
        </Button>
      }
    >
      The vault on the server was replaced by something that cannot be opened.{' '}
      {manifest
        ? 'Your bookmarks are still on this device, but changes cannot be saved.'
        : 'Repair brings back the latest version that can be opened. If another device still shows your bookmarks, use Repair there.'}{' '}
      Someone else may have access to your account, so also change your password
      in Settings, Security. This signs out all other devices.
    </Notice>
  )
}

/**
 * The vault is open, but the server does not accept the session: nothing can be
 * saved, and this device may hold the last copy. See lib/sessionEnd.
 */
export function UnknownSessionNotice({
  where
}: {
  where: 'popup' | 'library'
}) {
  const { session } = useAuthSession()
  if (!session.unknownToServer) return null
  if (session.isTooOld) return <OldSessionNotice />
  return where === 'popup' ? <PopupNotice /> : <LibraryNotice />
}

const UNKNOWN_SESSION =
  'The server does not know this session, so changes cannot be saved. Your bookmarks are still on this device.'

/** Locks only: signing in replaces the copy if the server has all of it */
function useSignInAgain() {
  const { logOut, logoutDialog } = useLogout()
  const signInAgain = async () => {
    if (await getStorageItem(STORAGE_KEYS.ENCRYPTED_MANIFEST)) await lockVault()
    // There was no room on disk: locking would lose what is open
    else logOut()
  }
  return { signInAgain, logoutDialog }
}

function OldSessionNotice() {
  const { signInAgain, logoutDialog } = useSignInAgain()
  return (
    <Notice
      actions={
        <Button size='sm' onClick={signInAgain}>
          Sign in again
        </Button>
      }
    >
      You have been signed in on this device for a long time. To save changes,
      please sign in again. Copy anything you are still typing first.
      {logoutDialog}
    </Notice>
  )
}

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
  const { signInAgain, logoutDialog } = useSignInAgain()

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
      {UNKNOWN_SESSION} Export them before you sign in again. {EXPORT_CONTENTS}
      {logoutDialog}
    </Notice>
  )
}
