import { useCallback } from 'react'

import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import { useKeptCopy } from '@/components/hooks/useKeptCopy'
import { usePasswordUnlock } from '@/components/hooks/usePasswordUnlock'

import AuthForm from '@/components/AuthForm'
import AuthScreen from '@/components/AuthScreen'
import KeptCopy from '@/components/parts/KeptCopy'
import PasswordUnlock from '@/components/parts/PasswordUnlock'

export default function Login() {
  const { login, phase } = useQueryAuth()
  const { navigate } = useNavigation()
  const keptCopy = useKeptCopy(login)
  const needsPasswordOnly = usePasswordUnlock(login)
  const handleOpened = useCallback(() => navigate('/bookmark'), [navigate])

  return (
    <AuthScreen>
      {keptCopy.isShown ? (
        <KeptCopy
          refusal={keptCopy.refusal}
          onOpened={handleOpened}
          onSignIn={keptCopy.showSignIn}
        />
      ) : needsPasswordOnly ? (
        <PasswordUnlock onUnlocked={handleOpened} />
      ) : (
        <AuthForm
          mode='login'
          title='Sign In'
          defaultButtonLabel='Unlock Vault'
          linkText={
            keptCopy.exists
              ? 'Back to the copy on this device'
              : 'Not registered? Create an account'
          }
          onLinkClick={
            keptCopy.exists ? keptCopy.showCopy : () => navigate('/register')
          }
          onSuccess={handleOpened}
          mutation={login}
          phase={phase}
        />
      )}
    </AuthScreen>
  )
}
