import { useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'

import Button from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import Text from '@/components/ui/Text'

/**
 * Log out. This erases the copy of the vault on this device, so it asks first if
 * the server does not know the session, as that copy may be the last one.
 * Every logout button must use this, and render `logoutDialog`.
 */
export function useLogout(onLoggedOut?: () => void) {
  const { logout } = useQueryAuth()
  const { session } = useAuthSession()
  const [isAsking, setIsAsking] = useState(false)

  const logOutNow = async () => {
    setIsAsking(false)
    await logout.mutateAsync().catch(() => {})
    onLoggedOut?.()
  }

  const logOut = () => {
    if (session?.unknownToServer) setIsAsking(true)
    else void logOutNow()
  }

  const logoutDialog = (
    <Dialog
      title='Delete the copy on this device?'
      open={isAsking}
      onClose={() => setIsAsking(false)}
      width={340}
      showCloseButton={false}
    >
      <Text size='2'>
        {session?.isTooOld
          ? 'What was saved on the server stays there. Anything that is only on this device is lost for good.'
          : 'The server does not know this session, so this may be the last copy of your bookmarks. If you have not exported them, they may be lost for good.'}
      </Text>
      {/* Cancel comes first, so it has the focus when the dialog opens */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
          marginTop: 16
        }}
      >
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={() => setIsAsking(false)}
        >
          Cancel
        </Button>
        <Button type='button' onClick={logOutNow}>
          Delete copy
        </Button>
      </div>
    </Dialog>
  )

  return { logOut, isLoggingOut: logout.isPending, logoutDialog }
}
