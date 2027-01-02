import { TriangleAlert } from 'lucide-react'
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useConnection } from '@/components/hooks/useConnection'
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

/**
 * The server does not answer. Also finds out how the last save ended, once it
 * does again, if it was lost on the way.
 */
export function ConnectionNotice() {
  const { manifest, reload, checkLastSave } = useManifest()
  const { isReachable, isChecking, check } = useConnection()
  const toast = useToast()

  const wasUnreachable = useRef(false)
  useEffect(() => {
    if (!isReachable) {
      wasUnreachable.current = true
      return
    }
    if (!wasUnreachable.current) return
    wasUnreachable.current = false
    // Signed in while the bookmarks could not be loaded
    if (!manifest) {
      void reload()
      return
    }
    const check = checkLastSave().then((outcome) => {
      if (outcome === 'saved') {
        toast.info('Your last change was saved after all.')
      } else if (outcome === 'changed') {
        toast.info(
          'Your vault changed while the server did not answer. Check whether your last change is there.'
        )
      } else if (outcome === 'notSaved') {
        toast.info('Your last change was not saved. Please make it again.')
      }
    })
    check.catch((error) =>
      console.warn('Could not check the last save:', error)
    )
  }, [isReachable, manifest, reload, checkLastSave, toast])

  if (isReachable) return null

  return (
    <Notice
      actions={
        <Button size='sm' onClick={check} disabled={isChecking}>
          {isChecking ? 'Checking...' : 'Check again'}
        </Button>
      }
    >
      {navigator.onLine ? 'The server does not answer.' : 'You are offline.'}{' '}
      You can still open and search your bookmarks, but changes cannot be saved.
    </Notice>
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
