import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useQueryPassword } from '@/components/hooks/queries/useQueryPassword'
import { useLogout } from '@/components/hooks/useLogout'

import Button from '@/components/ui/Button'
import ErrorMessage from '@/components/ui/ErrorMessage'
import PasswordInput from '@/components/ui/PasswordInput'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

/**
 * Password entry for a locked vault without a PIN, on a device that is still
 * signed in. It has no screen around it, so the popup and the library page can
 * both use it.
 */
export default function PasswordUnlock({
  onUnlocked
}: {
  onUnlocked: () => void
}) {
  const { isUnlocked } = useUnlockState()
  const unlock = useQueryPassword()
  const { logOut, isLoggingOut, logoutDialog } = useLogout()
  const [password, setPassword] = useState('')

  // Once the page knows, or it would show the lock screen again
  useEffect(() => {
    if (unlock.isSuccess && isUnlocked) onUnlocked()
  }, [unlock.isSuccess, isUnlocked, onUnlocked])

  // Disabling the field drops the focus: put it back after a failure
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!unlock.isError) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [unlock.isError])

  const isBusy = unlock.isPending || unlock.isSuccess || isLoggingOut

  return (
    <div className={styles.component}>
      <Text as='h1' size='3'>
        Unlock your vault
      </Text>
      {unlock.isError && <ErrorMessage message={unlock.error.message} />}
      <form
        ref={formRef}
        className={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (password && !isBusy) unlock.mutate(password)
        }}
      >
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
        <Button type='submit' disabled={!password || isBusy}>
          {unlock.isPending && <Loader2 className={styles.spinner} />}
          {unlock.isPending ? 'Unlocking...' : 'Unlock'}
        </Button>
      </form>
      <Text size='1' color='light' align='center'>
        Tip: with a PIN (Settings, Security) you do not have to type your
        password each time.
      </Text>
      <Button
        type='button'
        variant='ghost'
        color='light'
        onClick={logOut}
        disabled={isBusy}
      >
        Logout
      </Button>
      {logoutDialog}
    </div>
  )
}
