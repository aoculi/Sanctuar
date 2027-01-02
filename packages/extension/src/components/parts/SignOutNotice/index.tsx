import { Info, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import type { SignOutNotice as StoredNotice } from '@/lib/sessionEnd'
import { clearStorageItem, getStorageItem } from '@/lib/storage'

import Button from '@/components/ui/Button'

import styles from './styles.module.css'

const REASONS: Record<StoredNotice['reason'], string> = {
  session_revoked:
    'This device was signed out, from another device or by a password change.',
  session_expired:
    'This device was signed out because it had not connected for a long time.',
  account_deleted:
    'This account was deleted, and its data was removed from this device.'
}

function getText({ reason, vaultWasOpen, pinWasRemoved }: StoredNotice) {
  const sentences = [REASONS[reason]]
  if (reason !== 'account_deleted' && vaultWasOpen) {
    sentences.push('If you had unsaved changes, they are lost.')
  }
  if (pinWasRemoved) {
    sentences.push('Set your PIN again in Settings after signing in.')
  }
  return sentences.join(' ')
}

/** Above the sign-in form: why the server signed this device out, or asks again */
export default function SignOutNotice() {
  const { session } = useAuthSession()
  const [notice, setNotice] = useState<StoredNotice | null>(null)

  useEffect(() => {
    const load = () =>
      getStorageItem<StoredNotice>(STORAGE_KEYS.SIGN_OUT_NOTICE).then(
        setNotice,
        () => {}
      )
    const handleChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName === 'local' && STORAGE_KEYS.SIGN_OUT_NOTICE in changes) {
        void load()
      }
    }
    chrome.storage.onChanged.addListener(handleChange)
    void load()
    return () => chrome.storage.onChanged.removeListener(handleChange)
  }, [])

  if (session.isTooOld) {
    return (
      <div className={styles.component} role='status'>
        <Info size={14} className={styles.icon} />
        <span>
          You have been signed in on this device for a long time. For your
          security, please sign in again. Your bookmarks are still here.
        </span>
      </div>
    )
  }
  if (!notice || !REASONS[notice.reason]) return null

  return (
    <div className={styles.component} role='status'>
      <Info size={14} className={styles.icon} />
      <span>{getText(notice)}</span>
      <Button
        type='button'
        asIcon
        size='sm'
        variant='ghost'
        color='light'
        aria-label='Dismiss'
        onClick={() => {
          setNotice(null)
          clearStorageItem(STORAGE_KEYS.SIGN_OUT_NOTICE).catch(() => {})
        }}
      >
        <X size={14} />
      </Button>
    </div>
  )
}
