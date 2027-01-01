import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import type { VaultHistoryEntry } from '@/api/vault-api'
import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { manifestApi } from '@/components/hooks/queries/useQueryVault'
import { isUnreadable } from '@/lib/manifest'
import { countOf, formatRelativeTime } from '@/lib/utils'
import {
  countContents,
  getRestoreError,
  inspectVersion,
  type VaultContents
} from '@/lib/vaultHistory'

import Button from '@/components/ui/Button'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

export const VAULT_HISTORY_KEY = ['vault-history']

const formatDate = (timestamp: number) =>
  new Date(timestamp).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  })

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const describe = ({ bookmarks, collections, tags }: VaultContents) =>
  [
    countOf(bookmarks, 'bookmark'),
    countOf(collections, 'collection'),
    countOf(tags, 'tag')
  ].join(', ')

/** What restoring would do to the open vault */
function describeRestore({ bookmarks, comparison }: VaultContents): string {
  if (!comparison) return `It has ${countOf(bookmarks, 'bookmark')}.`
  const { added, missing } = comparison
  return [
    'Your bookmarks, collections and tags go back to how they were then.',
    added > 0 && `${countOf(added, 'bookmark')} will come back.`,
    missing > 0 &&
      `${countOf(missing, 'bookmark')} that you have now will be gone.`,
    'What you have now stays in this list, so you can undo this.'
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * The earlier versions of the vault that the server still has, to look into and to
 * restore. Only this device can open them (see lib/vaultHistory).
 */
export function VaultHistory() {
  const { session } = useAuthSession()
  const { manifest, isSaving, restore } = useManifest()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const toast = useToast()

  const [contents, setContents] = useState<
    Record<string, VaultContents | 'unreadable'>
  >({})
  /** The version being opened or restored, by ETag */
  const [busy, setBusy] = useState<string | null>(null)

  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: [...VAULT_HISTORY_KEY, session.userId],
    queryFn: manifestApi.fetchHistory,
    retry: false,
    gcTime: 0
  })

  /** @returns null if the version could not be opened, which the user then sees */
  const inspect = async (
    entry: VaultHistoryEntry
  ): Promise<VaultContents | null> => {
    setBusy(entry.etag)
    try {
      const found = await inspectVersion(entry.version, manifest, manifestApi)
      setContents((all) => ({ ...all, [entry.etag]: found }))
      return found
    } catch (error) {
      if (isUnreadable(error)) {
        setContents((all) => ({ ...all, [entry.etag]: 'unreadable' }))
      } else {
        toast.error(getRestoreError(error))
      }
      return null
    } finally {
      setBusy(null)
    }
  }

  const handleRestore = async (entry: VaultHistoryEntry) => {
    // Again if it was already shown: the open vault may have changed since
    const found = await inspect(entry)
    if (!found) return
    const date = formatDate(entry.created_at)
    const confirmed = await confirm({
      title: `Restore the version of ${date}?`,
      description: describeRestore(found),
      confirmLabel: 'Restore'
    })
    if (!confirmed) return

    setBusy(entry.etag)
    try {
      await restore(entry.version)
      toast.success(
        `Restored the version of ${date}. To undo, restore the first one in the list.`
      )
    } catch (error) {
      toast.error(getRestoreError(error))
    } finally {
      setBusy(null)
      queryClient.invalidateQueries({ queryKey: VAULT_HISTORY_KEY })
    }
  }

  const isBusy = busy !== null || isSaving

  return (
    <section className={styles.component} aria-labelledby='vault-history'>
      <div id='vault-history'>
        <Text size='3' weight='medium'>
          Earlier versions
        </Text>
      </div>
      <Text size='2' color='light'>
        Every change you save makes a new version of your vault. The server
        keeps the 10 latest earlier ones, and older ones for up to 30 days, with
        more time between them the older they are. They stay encrypted: only
        your devices can open them. Numbers include hidden bookmarks.
      </Text>
      {manifest && (
        <Text size='2'>Now: {describe(countContents(manifest, null))}</Text>
      )}

      {isPending && (
        <Text size='2' color='light'>
          Loading...
        </Text>
      )}

      {isError && (
        <div className={styles.row} role='alert'>
          <Text size='2'>Could not load the earlier versions.</Text>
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

      {!isError && data === null && (
        <Text size='2'>
          This server does not keep earlier versions yet. Update it to use this.
        </Text>
      )}

      {!isError && data?.length === 0 && (
        <Text size='2'>
          There are no earlier versions yet. The first one appears after your
          next change.
        </Text>
      )}

      {!isError && !!data?.length && (
        <ul className={styles.list}>
          {data.map((entry) => {
            const found = contents[entry.etag]
            const date = formatDate(entry.created_at)
            return (
              <li key={entry.etag} className={styles.row}>
                <div>
                  <Text size='2' weight='medium'>
                    {date}
                  </Text>
                  <Text size='2' color='light'>
                    {formatRelativeTime(entry.created_at)}
                    {' · '}
                    {formatSize(entry.size)}
                  </Text>
                  {found && (
                    <div role='status'>
                      <Text size='2'>
                        {found === 'unreadable'
                          ? 'Cannot be opened with your key.'
                          : describe(found)}
                      </Text>
                    </div>
                  )}
                </div>
                {found !== 'unreadable' && (
                  <div className={styles.actions}>
                    {!found && (
                      <Button
                        type='button'
                        size='sm'
                        variant='ghost'
                        color='light'
                        disabled={isBusy}
                        aria-label={`Show what is in the version of ${date}`}
                        onClick={() => inspect(entry)}
                      >
                        {busy === entry.etag ? 'Opening...' : 'Show contents'}
                      </Button>
                    )}
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      color='light'
                      disabled={isBusy}
                      aria-label={`Restore the version of ${date}`}
                      onClick={() => handleRestore(entry)}
                    >
                      Restore
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
