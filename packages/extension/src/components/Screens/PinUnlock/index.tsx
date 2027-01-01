import { useCallback } from 'react'

import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'

import AuthScreen from '@/components/AuthScreen'
import PinUnlockForm from '@/components/parts/pin/PinUnlockForm'

export default function PinUnlock() {
  const { navigate } = useNavigation()
  const handleUnlocked = useCallback(() => navigate('/bookmark'), [navigate])

  return (
    <AuthScreen>
      <PinUnlockForm
        onUnlocked={handleUnlocked}
        onLoggedOut={() => navigate('/login')}
      />
    </AuthScreen>
  )
}
