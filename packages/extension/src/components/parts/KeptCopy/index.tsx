import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useQueryLocalCopy } from '@/components/hooks/queries/useQueryLocalCopy'
import { useLogout } from '@/components/hooks/useLogout'

import PinUnlockForm from '@/components/parts/pin/PinUnlockForm'
import Button from '@/components/ui/Button'
import ErrorMessage from '@/components/ui/ErrorMessage'
import PasswordInput from '@/components/ui/PasswordInput'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

/**
 * Shown in place of the sign-in form while the server does not know the session
 * (see lib/sessionEnd): opens the copy of the vault on this device, so it can be
 * exported.
 */
export default function KeptCopy({
  refusal,
  onOpened,
  onSignIn
}: {
  /** Why a sign-in was just stopped */
  refusal: Error | null
  onOpened: () => void
  onSignIn: () => void
}) {
  const { isUnlocked, isLocked, canUnlockWithPin } = useUnlockState()
  const { session } = useAuthSession()
  const open = useQueryLocalCopy()
  const { logOut, isLoggingOut, logoutDialog } = useLogout()
  const [password, setPassword] = useState('')

  // Kept during the unlock, when the PIN is no longer needed
  const [usesPin, setUsesPin] = useState(canUnlockWithPin)
  useEffect(() => {
    if (isLocked && !canUnlockWithPin) setUsesPin(false)
  }, [isLocked, canUnlockWithPin])

  // Once the page knows, or it would show the lock screen again
  useEffect(() => {
    if (open.isSuccess && isUnlocked) onOpened()
  }, [open.isSuccess, isUnlocked, onOpened])

  // Disabling the field drops the focus: put it back after a failure
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!open.isError) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [open.isError])

  const isBusy = open.isPending || isLoggingOut

  return (
    <div className={styles.component}>
      <div className={styles.intro} role='status'>
        <Text as='h1' size='3'>
          Your bookmarks are still here
        </Text>
        <Text size='2' color='light'>
          {session.isTooOld
            ? 'This device has an encrypted copy of your bookmarks. You can open and export it. To save changes, sign in again.'
            : 'The server does not know this session. Its database may have been replaced, or its address changed. This device still has an encrypted copy of your bookmarks. Open it and export them before you sign in again.'}
        </Text>
      </div>

      {refusal && <ErrorMessage message={refusal.message} />}

      {usesPin ? (
        <PinUnlockForm onUnlocked={onOpened} canLogOut={false} />
      ) : (
        <form
          ref={formRef}
          className={styles.form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (password && !isBusy) open.mutate(password)
          }}
        >
          {open.isError && <ErrorMessage message={open.error.message} />}
          <PasswordInput
            size='lg'
            name='password'
            placeholder='Password'
            aria-label='Password'
            autoComplete='current-password'
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={isBusy}
            autoFocus
          />
          <Text size='1' color='light'>
            The password you last used on this device.
          </Text>
          <Button type='submit' disabled={!password || isBusy}>
            {open.isPending && <Loader2 className={styles.spinner} />}
            {open.isPending ? 'Opening...' : 'Open my bookmarks'}
          </Button>
        </form>
      )}

      <div className={styles.actions}>
        {usesPin && (
          <Button
            type='button'
            variant='ghost'
            color='light'
            onClick={() => setUsesPin(false)}
          >
            Use my password
          </Button>
        )}
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={onSignIn}
          disabled={isBusy}
        >
          Sign in again
        </Button>
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={logOut}
          disabled={isBusy}
        >
          Delete this copy…
        </Button>
      </div>
      {logoutDialog}
    </div>
  )
}
