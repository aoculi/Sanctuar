import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'

import AuthForm from '@/components/AuthForm'
import AuthScreen from '@/components/AuthScreen'

export default function Login() {
  const { login, phase } = useQueryAuth()
  const { navigate } = useNavigation()

  return (
    <AuthScreen>
      <AuthForm
        mode='login'
        title='Sign In'
        defaultButtonLabel='Unlock Vault'
        linkText='Not registered? Create an account'
        onLinkClick={() => navigate('/register')}
        onSuccess={() => navigate('/bookmark')}
        mutation={login}
        phase={phase}
      />
    </AuthScreen>
  )
}
