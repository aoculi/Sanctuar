import { memo, type RefObject, useMemo } from 'react'

import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useDragReorder, type SimpleDropZone } from '@/components/hooks/useDragReorder'
import { useLatest } from '@/components/hooks/useLatest'
import { useNearRows } from '@/components/hooks/useNearRows'
import { useTags } from '@/components/hooks/useTags'
import { sortBookmarks, type BookmarkSort } from '@/lib/bookmarkSort'
import { describeFailure } from '@/lib/errors'
import type { Bookmark } from '@/lib/types'

import LibraryRow, {
  type LibraryRowProps,
  useRowActions
} from '@/components/parts/Bookmarks/LibraryRow'

import styles from './styles.module.css'

interface BookmarkListProps {
  /** What the library shows, pinned ones included */
  bookmarks: Bookmark[]
  /** Rows can only be reordered by hand in 'manual' */
  sort?: BookmarkSort
  onEdit?: (bookmark: Bookmark) => void
  onAddTags?: (bookmark: Bookmark) => void
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
}

export default function BookmarkList({
  bookmarks,
  sort = 'manual',
  onEdit,
  onAddTags,
  selectedIds = new Set(),
  onToggleSelect
}: BookmarkListProps) {
  const { reorderBookmarks } = useBookmarks()
  const { tags } = useTags()
  const actions = useRowActions({
    onEdit,
    onAddTags,
    selectedIds,
    onToggleSelect
  })
  const toast = useToast()
  const canReorder = sort === 'manual'

  const {
    draggedId,
    getDropZone,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDragEnd,
    clearDragState,
    isDragging,
    getDropZoneForTarget
  } = useDragReorder<SimpleDropZone>()

  const filteredBookmarks = useMemo(
    () =>
      sortBookmarks(
        bookmarks.filter((bookmark) => !bookmark.pinned),
        sort
      ),
    [bookmarks, sort]
  )
  const { listRef, shownRows, isNear } = useNearRows(filteredBookmarks)

  const handleDrop = async (e: React.DragEvent, targetId: string) => {
    e.preventDefault()
    if (!draggedId || draggedId === targetId) {
      clearDragState()
      return
    }

    const zone = getDropZone(e)
    const currentIds = filteredBookmarks.map((b) => b.id)
    const draggedIndex = currentIds.indexOf(draggedId)
    const targetIndex = currentIds.indexOf(targetId)

    if (draggedIndex === -1 || targetIndex === -1) {
      clearDragState()
      return
    }

    const newIds = currentIds.filter((id) => id !== draggedId)
    const insertIndex = zone === 'above' ? targetIndex : targetIndex + 1
    const adjustedIndex = draggedIndex < targetIndex ? insertIndex - 1 : insertIndex
    newIds.splice(adjustedIndex, 0, draggedId)

    try {
      await reorderBookmarks(newIds)
    } catch (error) {
      toast.error(describeFailure('Failed to reorder', error))
    }
    clearDragState()
  }

  const drag = useLatest({
    canReorder,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleDragEnd
  })

  if (filteredBookmarks.length === 0) {
    return null
  }

  return (
    <div ref={listRef} className={styles.component}>
      {shownRows.map((bookmark: Bookmark, index) => (
        <ListItem
          key={bookmark.id}
          bookmark={bookmark}
          tags={tags}
          selected={selectedIds.has(bookmark.id)}
          isLight={!isNear(index)}
          actions={actions}
          isDragged={isDragging(bookmark.id)}
          dropZone={getDropZoneForTarget(bookmark.id)}
          drag={drag}
        />
      ))}
    </div>
  )
}

interface DragHandlers {
  canReorder: boolean
  handleDragStart: (id: string) => void
  handleDragOver: (e: React.DragEvent, id: string) => void
  handleDragLeave: () => void
  handleDrop: (e: React.DragEvent, id: string) => void
  handleDragEnd: () => void
}

interface ListItemProps extends LibraryRowProps {
  isDragged: boolean
  dropZone: SimpleDropZone | null
  /** An object that never changes, so that only changed rows are drawn again */
  drag: RefObject<DragHandlers>
}

const ListItem = memo(function ListItem({
  isDragged,
  dropZone,
  drag,
  ...row
}: ListItemProps) {
  const { id } = row.bookmark
  const dropZoneClass =
    dropZone === 'above'
      ? styles.dropAbove
      : dropZone === 'below'
        ? styles.dropBelow
        : ''

  return (
    <div
      className={`${styles.itemWrapper} ${isDragged ? styles.dragging : ''} ${dropZoneClass}`}
      draggable
      onDragStart={() =>
        drag.current.canReorder && drag.current.handleDragStart(id)
      }
      onDragOver={(e) =>
        drag.current.canReorder && drag.current.handleDragOver(e, id)
      }
      onDragLeave={() => drag.current.handleDragLeave()}
      onDrop={(e) => drag.current.handleDrop(e, id)}
      onDragEnd={() => drag.current.handleDragEnd()}
    >
      <LibraryRow {...row} />
    </div>
  )
})
