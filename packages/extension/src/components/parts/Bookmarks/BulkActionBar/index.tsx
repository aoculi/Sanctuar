import { Eye, EyeOff, FolderInput, Plus, Trash2 } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import { BOOKMARK_SORTS, type BookmarkSort } from '@/lib/bookmarkSort'
import { recoverFocus } from '@/lib/focus'

import MoveToCollectionModal from '@/components/parts/Bookmarks/MoveToCollectionModal'
import TagManageModal from '@/components/parts/Tags/TagManageModal'
import ActionBtn from '@/components/ui/ActionBtn'
import { Checkbox } from '@/components/ui/Checkbox'
import Select from '@/components/ui/Select'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface BulkActionBarProps {
  totalCount: number
  selectedIds: Set<string>
  onSelectAll: () => void
  onClearSelection: () => void
  sort: BookmarkSort
  onSortChange: (sort: BookmarkSort) => void
}

export default function BulkActionBar({
  totalCount,
  selectedIds,
  onSelectAll,
  onClearSelection,
  sort,
  onSortChange
}: BulkActionBarProps) {
  const { bookmarks, deleteBookmarks, updateBookmarks } = useBookmarks()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ deleteBookmarks })
  // The bookmarks to tag, fixed when the dialog opens: tagging can make them
  // leave the current filter, and so the selection, while it is still open
  const [idsToTag, setIdsToTag] = useState<string[] | null>(null)
  const [idsToMove, setIdsToMove] = useState<string[] | null>(null)

  const selectedCount = selectedIds.size
  const allSelected = selectedCount > 0 && selectedCount === totalCount

  // Check if all selected bookmarks are hidden
  const allSelectedHidden = useMemo(() => {
    if (selectedCount === 0) return false
    return Array.from(selectedIds).every((id) => {
      const bookmark = bookmarks.find((b) => b.id === id)
      return bookmark?.hidden === true
    })
  }, [selectedIds, selectedCount, bookmarks])

  // The action buttons leave the page with the selection, and would take the
  // keyboard focus with them
  const barRef = useRef<HTMLDivElement>(null)
  const focusSelectAll = () =>
    recoverFocus(() => barRef.current?.querySelector<HTMLElement>('input'))

  const handleBulkDelete = async () => {
    const plural = selectedCount === 1 ? '' : 's'
    const confirmed = await confirm({
      title: `Delete ${selectedCount} bookmark${plural}?`,
      confirmLabel: 'Delete'
    })
    if (!confirmed) return

    try {
      await latest.current.deleteBookmarks(Array.from(selectedIds))
      onClearSelection()
      toast.success(`${selectedCount} bookmark${plural} deleted`)
      focusSelectAll()
    } catch (error) {
      toast.error(`Failed to delete bookmarks: ${(error as Error).message}`)
    }
  }

  const handleBulkAddTags = () => {
    setIdsToTag(Array.from(selectedIds))
  }

  const handleToggleHidden = async () => {
    const newHiddenState = !allSelectedHidden
    try {
      await updateBookmarks(Array.from(selectedIds), { hidden: newHiddenState })
      onClearSelection()
      const action = newHiddenState ? 'hidden' : 'visible'
      toast.success(
        `${selectedCount} bookmark${selectedCount > 1 ? 's' : ''} ${action}`
      )
      focusSelectAll()
    } catch (error) {
      toast.error(`Failed to update bookmarks: ${(error as Error).message}`)
    }
  }

  return (
    <>
      <div ref={barRef} className={styles.component}>
        <div className={styles.left}>
          <Checkbox
            checked={allSelected}
            onChange={onSelectAll}
            aria-label='Select all bookmarks'
            label={
              <Text as='span' size='2' weight='medium'>
                bookmark{selectedCount > 1 ? 's' : ''}
              </Text>
            }
          />
          {selectedCount > 0 && (
            <div className={styles.actions}>
              <ActionBtn
                icon={Plus}
                label='Add Tags'
                variant='bordered'
                size='sm'
                onClick={handleBulkAddTags}
              />
              <ActionBtn
                icon={FolderInput}
                label='Move'
                title='Move to a collection'
                variant='bordered'
                size='sm'
                onClick={() => setIdsToMove(Array.from(selectedIds))}
              />
              <ActionBtn
                icon={allSelectedHidden ? Eye : EyeOff}
                label={allSelectedHidden ? 'Show' : 'Hide'}
                variant='bordered'
                size='sm'
                onClick={handleToggleHidden}
              />
              <ActionBtn
                icon={Trash2}
                label='Delete'
                variant='bordered'
                size='sm'
                onClick={handleBulkDelete}
              />
            </div>
          )}
        </div>
        <div className={styles.right}>
          <span className={styles.count} role='status'>
            {selectedCount} selected
          </span>
          <div className={styles.sort}>
            <Select
              size='sm'
              aria-label='Sort bookmarks'
              value={sort}
              onChange={(e) => onSortChange(e.target.value as BookmarkSort)}
            >
              {BOOKMARK_SORTS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <MoveToCollectionModal
        bookmarkIds={idsToMove}
        onClose={() => setIdsToMove(null)}
        onMoved={() => {
          setIdsToMove(null)
          onClearSelection()
          focusSelectAll()
        }}
      />
      <TagManageModal
        open={idsToTag !== null}
        onClose={() => setIdsToTag(null)}
        bookmark={null}
        bookmarkIds={idsToTag ?? []}
      />
    </>
  )
}
