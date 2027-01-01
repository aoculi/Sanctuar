import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import {
  fetchActiveSessions,
  fetchEndOtherSessions,
  fetchEndSession,
  type ActiveSession
} from '@/api/auth-api'
import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import type { ApiError } from '@/lib/api'
import { formatRelativeTime } from '@/lib/utils'

import Button from '@/components/ui/Button'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

export const ACTIVE_SESSIONS_KEY = ['active-sessions']

const WHAT_HAPPENS =
  'The next time it contacts the server, it returns to the sign-in screen, and its copy of your vault is removed. Changes not saved there are lost.'

function getDeviceName({ browser, os }: ActiveSession): string {
  if (browser && os) return `${browser} on ${os}`
  return browser ?? (os ? `Unknown browser on ${os}` : 'Unknown browser')
}

function Time({ label, timestamp }: { label: string; timestamp: number }) {
  return (
    <span title={new Date(timestamp).toLocaleString()}>
      {label} {formatRelativeTime(timestamp)}
    </span>
  )
}

/** The devices that are signed in to this account, with a way to sign them out */
export function ActiveSessions() {
  const { session } = useAuthSession()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const toast = useToast()

  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: [...ACTIVE_SESSIONS_KEY, session.userId],
    queryFn: fetchActiveSessions,
    retry: false,
    gcTime: 0
  })

  const { mutate: signOut, isPending: isSigningOut } = useMutation<
    unknown,
    ApiError,
    ActiveSession | 'others'
  >({
    mutationFn: (target) =>
      target === 'others'
        ? fetchEndOtherSessions()
        : fetchEndSession(target.id).catch((error: ApiError) => {
            // It ended meanwhile, which is what the user wants
            if (error.status !== 404) throw error
          }),
    onSuccess: (_data, target) =>
      toast.success(
        target === 'others'
          ? 'All other devices are signed out.'
          : `${getDeviceName(target)} is signed out.`
      ),
    onError: () =>
      toast.error('Could not sign out. Check your connection and try again.'),
    // Also after an error: the server may have done it before its answer got lost
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ACTIVE_SESSIONS_KEY })
  })

  const handleSignOut = async (target: ActiveSession | 'others') => {
    const confirmed = await confirm(
      target === 'others'
        ? {
            title: 'Sign out all other devices?',
            description: `This applies to each of them: ${WHAT_HAPPENS[0].toLowerCase()}${WHAT_HAPPENS.slice(1)}`,
            confirmLabel: 'Sign out all'
          }
        : {
            title: `Sign out ${getDeviceName(target)}?`,
            description: WHAT_HAPPENS,
            confirmLabel: 'Sign out'
          }
    )
    if (confirmed) signOut(target)
  }

  // This device first, then the one used last
  const lastUsed = (s: ActiveSession) => s.last_used_at ?? s.created_at
  const sessions = [...(data ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || lastUsed(b) - lastUsed(a)
  )

  return (
    <section className={styles.component} aria-labelledby='active-sessions'>
      <div id='active-sessions'>
        <Text size='3' weight='medium'>
          Active sessions
        </Text>
      </div>

      {isPending && (
        <Text size='2' color='light'>
          Loading...
        </Text>
      )}

      {isError && (
        <div className={styles.row} role='alert'>
          <Text size='2'>Could not load your active sessions.</Text>
          <Button
            type='button'
            size='sm'
            variant='ghost'
            color='light'
            disabled={isFetching}
            onClick={() => refetch()}
          >
            Try again
          </Button>
        </div>
      )}

      {!isError && sessions.length > 0 && (
        <ul className={styles.list}>
          {sessions.map((item) => (
            <li key={item.id} className={styles.row}>
              <div>
                <Text size='2' weight='medium'>
                  {getDeviceName(item)}
                  {item.current && (
                    <span className={styles.current}>This device</span>
                  )}
                </Text>
                <Text size='2' color='light'>
                  <Time label='Signed in' timestamp={item.created_at} />
                  {item.last_used_at !== null && (
                    <>
                      {' · '}
                      <Time label='Last used' timestamp={item.last_used_at} />
                    </>
                  )}
                </Text>
              </div>
              {!item.current && (
                <Button
                  type='button'
                  size='sm'
                  variant='ghost'
                  color='light'
                  disabled={isSigningOut}
                  aria-label={`Sign out ${getDeviceName(item)}`}
                  onClick={() => handleSignOut(item)}
                >
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Text size='2' color='light'>
        A device loses access the next time it contacts the server. Until then,
        as long as its browser stays open, someone who has it can still open the
        copy of your vault on it if it was left unlocked, or with its PIN.
      </Text>

      {!isError && sessions.length > 1 && (
        <div>
          <Button
            type='button'
            disabled={isSigningOut}
            onClick={() => handleSignOut('others')}
          >
            {isSigningOut && <Loader2 className={styles.spinner} />}
            Sign out all other devices
          </Button>
        </div>
      )}
    </section>
  )
}
