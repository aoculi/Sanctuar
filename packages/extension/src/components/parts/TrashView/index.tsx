import { Globe, RotateCcw, SearchX, Trash2 } from 'lucide-react'
import { useMemo } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { TRASH_TOASTS } from '@/components/hooks/providers/useDeleteWithUndoProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useBookmarkSelection } from '@/components/hooks/useBookmarkSelection'
import { useLatest } from '@/components/hooks/useLatest'
import { useNearRows } from '@/components/hooks/useNearRows'
import { useTags } from '@/components/hooks/useTags'
import { useTrash } from '@/components/hooks/useTrash'
import { describeFailure } from '@/lib/errors'
import { recoverFocus } from '@/lib/focus'
import { getIconUrl } from '@/lib/icons'
import { getDaysLeft, TRASH_DAYS } from '@/lib/trash'
import type { TrashedBookmark } from '@/lib/types'
import { formatRelativeTime, getHostname, normalizeUrl } from '@/lib/utils'
import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import ActionBtn from '@/components/ui/ActionBtn'
import Button from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import EmptyState from '@/components/ui/EmptyState'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface TrashViewProps {
  searchQuery: string
  selectedTags: string[]
  onClearSearch: () => void
}

/** Not "cannot be undone": the vault history can still have them */
const NO_UNDO =
  'You cannot restore this from the trash afterwards. Earlier versions of your vault, in Settings, can still have it for a while.'

const count = (n: number) => `${n} bookmark${n === 1 ? '' : 's'}`

/** Deleted bookmarks, in the library's main area */
export default function TrashView({
  searchQuery,
  selectedTags,
  onClearSearch
}: TrashViewProps) {
  const { trash, restoreFromTrash, deleteForGood } = useTrash()
  const { bookmarks } = useBookmarks()
  const { tags } = useTags()
  const { settings } = useSettings()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ restoreFromTrash, deleteForGood })

  const isFiltering = searchQuery.trim() !== '' || selectedTags.length > 0
  const visible = useMemo(
    () =>
      (
        filterVisibleBookmarks(trash, {
          tags,
          searchQuery,
          selectedTags,
          collectionId: null,
          showHidden: settings.showHiddenBookmarks
        }) as TrashedBookmark[]
      ).sort((a, b) => b.deleted_at - a.deleted_at),
    [trash, tags, searchQuery, selectedTags, settings.showHiddenBookmarks]
  )
  const {
    selectedIds,
    handleToggleSelect,
    handleSelectAll,
    handleClearSelection
  } = useBookmarkSelection(visible)
  const { listRef, shownRows, isNear } = useNearRows(visible)
  const selected = visible.filter((entry) => selectedIds.has(entry.id))

  // What was used leaves the page with its row
  const focusRow = (index: number) =>
    recoverFocus(() => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>('input') ?? []
      return (
        rows[Math.min(index, rows.length - 1)] ??
        document.querySelector<HTMLElement>('[data-bookmarks-main]')
      )
    })

  /** @returns false when it failed; the user has been told why */
  const run = async (
    entries: TrashedBookmark[],
    action: () => Promise<void>,
    done: string,
    failed: string
  ) => {
    const index = visible.findIndex((entry) => entry.id === entries[0]?.id)
    try {
      await action()
      toast.success(done, { group: TRASH_TOASTS })
      focusRow(index)
    } catch (error) {
      toast.error(describeFailure(failed, error), { group: TRASH_TOASTS })
    }
  }

  const restore = (entries: TrashedBookmark[]) => {
    // Saved again since. Says nothing about hidden ones while those are hidden.
    const saved = new Set(
      bookmarks
        .filter((b) => settings.showHiddenBookmarks || !b.hidden)
        .map((b) => normalizeUrl(b.url))
    )
    const twice = entries.filter((e) => saved.has(normalizeUrl(e.url))).length
    const note =
      twice === 0
        ? ''
        : entries.length === 1
          ? '. This page was saved again meanwhile, so you now have it twice.'
          : `. ${twice} of these pages ${twice === 1 ? 'was' : 'were'} saved again meanwhile, so you now have ${twice === 1 ? 'it' : 'them'} twice.`
    return run(
      entries,
      () => latest.current.restoreFromTrash(entries),
      (entries.length === 1
        ? 'Bookmark restored'
        : `${count(entries.length)} restored`) + note,
      'Failed to restore'
    )
  }

  const remove = async (
    entries: TrashedBookmark[],
    question: { title: string; description: string; confirmLabel: string }
  ) => {
    if (!(await confirm(question))) return
    await run(
      entries,
      () => latest.current.deleteForGood(entries.map((entry) => entry.id)),
      entries.length === 1
        ? 'Bookmark deleted for good'
        : `${count(entries.length)} deleted for good`,
      'Failed to delete'
    )
  }

  const removeForGood = (entries: TrashedBookmark[]) =>
    remove(entries, {
      title:
        entries.length === 1
          ? 'Delete this bookmark for good?'
          : `Delete ${count(entries.length)} for good?`,
      description:
        entries.length === 1
          ? `${entries[0].title || entries[0].url}\n${NO_UNDO}`
          : NO_UNDO,
      confirmLabel: 'Delete for good'
    })

  const emptyTrash = () =>
    remove(visible, {
      title: 'Empty the trash?',
      description:
        `${count(visible.length)} will be deleted for good. ${NO_UNDO}` +
        // Always said, so it does not tell whether there are any
        (settings.showHiddenBookmarks
          ? ''
          : ' Hidden bookmarks are not part of this: show them first to delete them too.'),
      confirmLabel: 'Empty trash'
    })

  const now = Date.now()

  return (
    <div className={styles.component}>
      <div className={styles.header}>
        <div className={styles.headerText}>
          <Text as='h1' size='3' weight='medium'>
            Trash
          </Text>
          <Text as='p' size='2' color='light' className={styles.intro}>
            Deleted bookmarks stay here for {TRASH_DAYS} days, then they are
            deleted for good. If your vault runs out of room, the oldest go
            sooner.
          </Text>
        </div>
        {visible.length > 0 && !isFiltering && (
          <ActionBtn
            icon={Trash2}
            label='Empty trash'
            variant='bordered'
            size='sm'
            onClick={emptyTrash}
          />
        )}
      </div>

      {visible.length === 0 ? (
        isFiltering ? (
          <EmptyState
            icon={SearchX}
            title='No deleted bookmark matches your search'
          >
            <Button type='button' onClick={onClearSearch}>
              Clear search
            </Button>
          </EmptyState>
        ) : (
          <EmptyState icon={Trash2} title='The trash is empty' />
        )
      ) : (
        <>
          <div className={styles.toolbar}>
            <Checkbox
              checked={selectedIds.size === visible.length}
              onChange={handleSelectAll}
              aria-label='Select all deleted bookmarks'
              label={
                <Text as='span' size='2' weight='medium'>
                  Select all
                </Text>
              }
            />
            {selected.length > 0 && (
              <div className={styles.actions}>
                <ActionBtn
                  icon={RotateCcw}
                  label='Restore'
                  variant='bordered'
                  size='sm'
                  onClick={() => restore(selected).then(handleClearSelection)}
                />
                <ActionBtn
                  icon={Trash2}
                  label='Delete for good'
                  variant='bordered'
                  size='sm'
                  onClick={() => removeForGood(selected)}
                />
              </div>
            )}
            <span className={styles.count} role='status'>
              {selected.length} selected
            </span>
          </div>

          <div ref={listRef}>
            {shownRows.map((entry, index) => {
              const isLight = !isNear(index)
              const title = entry.title || '(Untitled)'
              const faviconUrl = isLight
                ? null
                : getIconUrl(entry.picture, entry.url)
              const daysLeft = getDaysLeft(entry, now)
              return (
                <div
                  key={entry.id}
                  className={`${styles.row} ${selectedIds.has(entry.id) ? styles.selected : ''}`}
                  data-trash-row={entry.id}
                >
                  <Checkbox
                    checked={selectedIds.has(entry.id)}
                    onChange={() => handleToggleSelect(entry.id)}
                    aria-label={`Select ${title}`}
                  />
                  <div className={styles.favicon}>
                    {isLight ? null : faviconUrl ? (
                      <img
                        src={faviconUrl}
                        alt=''
                        width={16}
                        height={16}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none'
                        }}
                      />
                    ) : (
                      <Globe size={16} className={styles.faviconPlaceholder} />
                    )}
                  </div>
                  <div className={styles.info}>
                    <span className={styles.title}>{title}</span>
                    <span className={styles.detail}>
                      {getHostname(entry.url)}
                    </span>
                    <span className={styles.detail}>
                      Deleted{' '}
                      {formatRelativeTime(Math.min(entry.deleted_at, now), now)}
                      , {daysLeft} day{daysLeft === 1 ? '' : 's'} left
                    </span>
                  </div>
                  {!isLight && (
                    <div className={styles.actions}>
                      <ActionBtn
                        icon={RotateCcw}
                        size='sm'
                        onClick={() => restore([entry])}
                        title='Restore'
                        aria-label={`Restore ${title}`}
                      />
                      <ActionBtn
                        icon={Trash2}
                        danger
                        size='sm'
                        onClick={() => removeForGood([entry])}
                        title='Delete for good'
                        aria-label={`Delete ${title} for good`}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
