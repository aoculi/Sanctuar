import { useMemo } from 'react'

import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarkActions } from '@/components/hooks/useBookmarkActions'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useDragReorder, type SimpleDropZone } from '@/components/hooks/useDragReorder'
import { useTags } from '@/components/hooks/useTags'
import { sortBookmarks, type BookmarkSort } from '@/lib/bookmarkSort'
import type { Bookmark } from '@/lib/types'
import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'

import styles from './styles.module.css'

interface BookmarkListProps {
  searchQuery: string
  selectedTags: string[]
  selectedCollectionId: string | null
  /** Rows can only be reordered by hand in 'manual' */
  sort?: BookmarkSort
  onEdit?: (bookmark: Bookmark) => void
  onAddTags?: (bookmark: Bookmark) => void
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
}

export default function BookmarkList({
  searchQuery,
  selectedTags,
  selectedCollectionId,
  sort = 'manual',
  onEdit,
  onAddTags,
  selectedIds = new Set(),
  onToggleSelect
}: BookmarkListProps) {
  const { bookmarks, reorderBookmarks } = useBookmarks()
  const { togglePin, removeBookmark } = useBookmarkActions()
  const { tags } = useTags()
  const { settings } = useSettings()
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

  const filteredBookmarks = useMemo(() => {
    const filtered = filterVisibleBookmarks(bookmarks, {
      tags,
      searchQuery,
      selectedTags,
      collectionId: selectedCollectionId,
      showHidden: settings.showHiddenBookmarks
    }).filter((bookmark) => !bookmark.pinned)

    return sortBookmarks(filtered, sort)
  }, [
    bookmarks,
    tags,
    searchQuery,
    selectedTags,
    selectedCollectionId,
    settings.showHiddenBookmarks,
    sort
  ])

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
      toast.error(`Failed to reorder: ${(error as Error).message}`)
    }
    clearDragState()
  }

  const getDropZoneClass = (bookmarkId: string) => {
    const zone = getDropZoneForTarget(bookmarkId)
    if (!zone) return ''
    return zone === 'above' ? styles.dropAbove : styles.dropBelow
  }

  if (filteredBookmarks.length === 0) {
    return null
  }

  return (
    <div className={styles.component}>
      {filteredBookmarks.map((bookmark: Bookmark) => (
        <div
          key={bookmark.id}
          className={`${styles.itemWrapper} ${isDragging(bookmark.id) ? styles.dragging : ''} ${getDropZoneClass(bookmark.id)}`}
          draggable
          onDragStart={() => canReorder && handleDragStart(bookmark.id)}
          onDragOver={(e) => canReorder && handleDragOver(e, bookmark.id)}
          onDragLeave={handleDragLeave}
          onDrop={(e) => handleDrop(e, bookmark.id)}
          onDragEnd={handleDragEnd}
        >
          <BookmarkRow
            bookmark={bookmark}
            tags={tags}
            onTogglePin={() => togglePin(bookmark)}
            onEdit={onEdit ? () => onEdit(bookmark) : undefined}
            onDelete={() => removeBookmark(bookmark)}
            onAddTags={onAddTags ? () => onAddTags(bookmark) : undefined}
            getDragIds={() =>
              selectedIds.has(bookmark.id) ? [...selectedIds] : [bookmark.id]
            }
            selected={selectedIds.has(bookmark.id)}
            onToggleSelect={
              onToggleSelect ? () => onToggleSelect(bookmark.id) : undefined
            }
          />
        </div>
      ))}
    </div>
  )
}
