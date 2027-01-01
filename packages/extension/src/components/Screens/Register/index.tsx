import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'

import AuthForm from '@/components/AuthForm'
import AuthScreen from '@/components/AuthScreen'

export default function Register() {
  const { register, phase } = useQueryAuth()
  const { navigate } = useNavigation()

  return (
    <AuthScreen>
      <AuthForm
        mode='register'
        title='Create Account'
        defaultButtonLabel='Create Account'
        linkText='Already have an account? Sign in'
        onLinkClick={() => navigate('/login')}
        onSuccess={() => navigate('/bookmark')}
        mutation={register}
        phase={phase}
      />
    </AuthScreen>
  )
}
