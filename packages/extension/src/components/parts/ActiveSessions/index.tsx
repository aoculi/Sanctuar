import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { fetchActiveSessions, type ActiveSession } from '@/api/auth-api'
import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { formatRelativeTime } from '@/lib/utils'

import {
  SignOutDevicesModal,
  type SignOutRequest
} from '@/components/parts/SignOutDevicesModal'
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
  const toast = useToast()
  const [request, setRequest] = useState<
    (SignOutRequest & { done: string }) | null
  >(null)

  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: [...ACTIVE_SESSIONS_KEY, session.userId],
    queryFn: fetchActiveSessions,
    retry: false,
    gcTime: 0
  })

  const askToSignOut = (target: ActiveSession | 'others') =>
    setRequest(
      target === 'others'
        ? {
            target: { all_others: true },
            title: 'Sign out all other devices?',
            description: `This applies to each of them: ${WHAT_HAPPENS[0].toLowerCase()}${WHAT_HAPPENS.slice(1)}`,
            confirmLabel: 'Sign out all',
            done: 'All other devices are signed out.'
          }
        : {
            target: { session_id: target.id },
            title: `Sign out ${getDeviceName(target)}?`,
            description: WHAT_HAPPENS,
            confirmLabel: 'Sign out',
            done: `${getDeviceName(target)} is signed out.`
          }
    )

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
                  aria-label={`Sign out ${getDeviceName(item)}`}
                  onClick={() => askToSignOut(item)}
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
          <Button type='button' onClick={() => askToSignOut('others')}>
            Sign out all other devices
          </Button>
        </div>
      )}

      <SignOutDevicesModal
        request={request}
        onClose={() => setRequest(null)}
        onDone={() => {
          if (request) toast.success(request.done)
          setRequest(null)
        }}
        onSettled={() =>
          queryClient.invalidateQueries({ queryKey: ACTIVE_SESSIONS_KEY })
        }
      />
    </section>
  )
}
