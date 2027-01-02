import { useIsMutating } from '@tanstack/react-query'
import { Lock, Settings2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import { useKeptCopy } from '@/components/hooks/useKeptCopy'
import { usePasswordUnlock } from '@/components/hooks/usePasswordUnlock'
import { ACCOUNT_CREATED } from '@/lib/signIn'

import AuthForm from '@/components/AuthForm'
import KeptCopy from '@/components/parts/KeptCopy'
import PasswordUnlock from '@/components/parts/PasswordUnlock'
import PinUnlockForm from '@/components/parts/pin/PinUnlockForm'
import Button from '@/components/ui/Button'
import ErrorMessage from '@/components/ui/ErrorMessage'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

type Mode = 'login' | 'register' | 'pin'

/**
 * Replaces the library while the vault is locked or the user is signed out,
 * and lets them unlock or sign in right there.
 */
export default function LockMessage({
  onUnlocked
}: {
  onUnlocked: () => void
}) {
  const { isAuthenticated } = useAuthSession()
  const { isLocked, canUnlockWithPin } = useUnlockState()
  const { login, register, phase } = useQueryAuth()
  const { navigate } = useNavigation()
  const { manifest } = useManifest()
  const toast = useToast()
  const isBusy = useIsMutating() > 0
  const keptCopy = useKeptCopy(login, register)
  const needsPasswordOnly = usePasswordUnlock(login, register)

  // "Sign in to continue" is over, also if that happened in the popup
  useEffect(() => () => toast.clearGroup(ACCOUNT_CREATED), [toast])

  // KeptCopy asks for the PIN itself, and the form must stay within reach
  const canUsePin = canUnlockWithPin && !keptCopy.exists
  const wantsPin = isAuthenticated && isLocked && canUsePin
  const [mode, setMode] = useState<Mode>(wantsPin ? 'pin' : 'login')

  // Signing in passes through "authenticated but still locked", and a PIN
  // unlock through "unlocked but nothing loaded yet". Keep the same form during
  // these steps, and after a failure, so its progress and errors stay visible.
  const holdForm = isBusy || login.isError || register.isError
  const needsPassword = !isAuthenticated || (isLocked && !canUsePin)
  useEffect(() => {
    if (holdForm) return
    if (wantsPin) setMode('pin')
    else if (needsPassword) {
      setMode((current) => (current === 'pin' ? 'login' : current))
    }
  }, [holdForm, wantsPin, needsPassword])

  return (
    <main className={styles.component}>
      <div className={styles.content}>
        <div className={styles.intro}>
          <Lock size={32} strokeWidth={1.5} />
          {/* KeptCopy has its own title */}
          {!keptCopy.isShown && (
            <>
              <Text size='4' weight='medium' align='center'>
                {/* The session already exists while a sign-in is still running */}
                {mode === 'pin' ||
                needsPasswordOnly ||
                (isAuthenticated && !isBusy)
                  ? 'Your Sanctuar session is locked.'
                  : 'You are signed out of Sanctuar.'}
              </Text>
              <Text size='2' color='light' align='center'>
                {mode === 'pin'
                  ? 'Unlock with your PIN to access your bookmarks.'
                  : needsPasswordOnly
                    ? 'Enter your password to access your bookmarks.'
                    : mode === 'register'
                      ? 'Create an account to start saving bookmarks.'
                      : 'Please log in to access your bookmarks.'}
              </Text>
            </>
          )}
        </div>

        {!isBusy && login.isSuccess && !manifest && (
          <ErrorMessage message='You are signed in, but your bookmarks could not be loaded. Please try again.' />
        )}

        <div className={styles.form}>
          {keptCopy.isShown ? (
            <KeptCopy
              refusal={keptCopy.refusal}
              onOpened={onUnlocked}
              onSignIn={() => {
                setMode('login')
                keptCopy.showSignIn()
              }}
            />
          ) : mode === 'pin' ? (
            <PinUnlockForm
              onUnlocked={onUnlocked}
              onLoggedOut={() => setMode('login')}
            />
          ) : needsPasswordOnly ? (
            <PasswordUnlock onUnlocked={onUnlocked} />
          ) : (
            <AuthForm
              key={mode}
              mode={mode}
              title={mode === 'login' ? 'Sign In' : 'Create Account'}
              defaultButtonLabel={
                mode === 'login' ? 'Unlock Vault' : 'Create Account'
              }
              linkText={
                keptCopy.exists
                  ? 'Back to the copy on this device'
                  : mode === 'login'
                    ? 'Not registered? Create an account'
                    : 'Already have an account? Sign in'
              }
              onLinkClick={() => {
                login.reset()
                register.reset()
                if (keptCopy.exists) keptCopy.showCopy()
                else setMode(mode === 'login' ? 'register' : 'login')
              }}
              onSuccess={onUnlocked}
              mutation={mode === 'login' ? login : register}
              phase={phase}
            />
          )}
        </div>

        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={() => navigate('/settings')}
          disabled={isBusy}
        >
          <Settings2 strokeWidth={1} size={16} />
          Settings
        </Button>
      </div>
    </main>
  )
}
