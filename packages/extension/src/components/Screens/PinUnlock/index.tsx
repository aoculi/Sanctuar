import { useIsMutating } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'

import AuthScreen from '@/components/AuthScreen'
import PinUnlockForm from '@/components/parts/pin/PinUnlockForm'
import Login from '@/components/Screens/Login'

export default function PinUnlock() {
  const { navigate } = useNavigation()
  const { session } = useAuthSession()
  const handleUnlocked = useCallback(() => navigate('/bookmark'), [navigate])

  // The server does not know the session: Login offers to open the copy on this
  // device, with the PIN too. Signing in from there replaces the session, which
  // must not take the form away.
  const isUnknown = !!session.unknownToServer
  const isBusy = useIsMutating() > 0
  const [showsLogin, setShowsLogin] = useState(isUnknown)
  useEffect(() => {
    if (!isBusy) setShowsLogin(isUnknown)
  }, [isUnknown, isBusy])
  if (isUnknown || showsLogin) return <Login />

  return (
    <AuthScreen>
      <PinUnlockForm
        onUnlocked={handleUnlocked}
        onLoggedOut={() => navigate('/login')}
      />
    </AuthScreen>
  )
}
