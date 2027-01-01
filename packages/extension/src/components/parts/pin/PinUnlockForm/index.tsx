import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useQueryPin } from '@/components/hooks/queries/useQueryPin'
import { useLogout } from '@/components/hooks/useLogout'
import { PIN_ERRORS, PIN_FAILED_ATTEMPTS_THRESHOLD } from '@/lib/pin'

import Button from '@/components/ui/Button'
import PinInput from '@/components/ui/PinInput'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

function getButtonLabel(
  phase: 'idle' | 'verifying' | 'unlocking' | 'loading'
): string {
  switch (phase) {
    case 'verifying':
      return 'Verifying...'
    case 'unlocking':
    case 'loading':
      return 'Unlocking...'
    default:
      return 'Unlock'
  }
}

interface PinUnlockFormProps {
  onUnlocked: () => void
  onLoggedOut?: () => void
  canLogOut?: boolean
}

/**
 * PIN entry for a locked vault. It has no screen around it, so the popup and
 * the library page can both use it.
 */
export default function PinUnlockForm({
  onUnlocked,
  onLoggedOut,
  canLogOut = true
}: PinUnlockFormProps) {
  const { logOut, isLoggingOut, logoutDialog } = useLogout(onLoggedOut)
  const { isUnlocked } = useUnlockState()
  const [pin, setPin] = useState('')
  const { unlockWithPin, phase, lockState } = useQueryPin()

  useEffect(() => {
    // Wait for both mutation success AND unlock state update
    // This prevents race condition where route guard redirects back
    if (unlockWithPin.isSuccess && isUnlocked) {
      onUnlocked()
    }
  }, [unlockWithPin.isSuccess, isUnlocked, onUnlocked])

  const handlePinComplete = (completedPin: string) => {
    // Once it worked, the full PIN is still in the field: don't send it again
    if (!unlockWithPin.isPending && !unlockWithPin.isSuccess) {
      unlockWithPin.mutateAsync(completedPin).catch(() => {
        // Clear PIN on error
        setPin('')
      })
    }
  }

  const handlePinChange = (newPin: string) => {
    setPin(newPin)
  }

  const remainingAttempts = lockState
    ? PIN_FAILED_ATTEMPTS_THRESHOLD - lockState.failedPinAttempts
    : PIN_FAILED_ATTEMPTS_THRESHOLD

  const isLocked = lockState?.isHardLocked

  return (
    <div className={styles.component}>
      <Text as='h1' size='3'>
        Enter PIN
      </Text>
      {isLocked ? (
        <div className={styles.lockedMessage} role='alert'>
          <Text size='2' align='center'>
            Too many failed attempts. Log out, then sign in with your password.
          </Text>
          {canLogOut && (
            <Button
              onClick={logOut}
              disabled={isLoggingOut}
              className={styles.button}
            >
              Logout
            </Button>
          )}
        </div>
      ) : (
        <>
          <PinInput
            // A new field after a wrong PIN, so it gets the focus back
            key={unlockWithPin.isError ? unlockWithPin.submittedAt : 0}
            value={pin}
            onChange={handlePinChange}
            onComplete={handlePinComplete}
            disabled={unlockWithPin.isPending}
            autoFocus
          />

          {unlockWithPin.isError && (
            <div className={styles.error} role='alert'>
              <Text size='2'>
                {unlockWithPin.error?.message === PIN_ERRORS.wrongPin ? (
                  <>
                    Invalid PIN. {remainingAttempts} attempt
                    {remainingAttempts !== 1 ? 's' : ''} remaining.
                  </>
                ) : unlockWithPin.error?.message === PIN_ERRORS.offline ||
                  unlockWithPin.error?.message === PIN_ERRORS.unknownSession ? (
                  unlockWithPin.error.message
                ) : (
                  'Unable to unlock. Please try again.'
                )}
              </Text>
            </div>
          )}

          {unlockWithPin.isPending && (
            <div className={styles.loadingContainer} role='status'>
              <Loader2 className={styles.spinner} />
              <Text size='2' color='light'>
                {getButtonLabel(phase)}
              </Text>
            </div>
          )}

          {canLogOut && (
            <div className={styles.logoutLink}>
              <Button
                variant='ghost'
                onClick={logOut}
                disabled={unlockWithPin.isPending || isLoggingOut}
                color='light'
              >
                Logout
              </Button>
            </div>
          )}
        </>
      )}
      {logoutDialog}
    </div>
  )
}
