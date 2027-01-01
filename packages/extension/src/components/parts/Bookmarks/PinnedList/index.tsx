import { Pin } from 'lucide-react'
import { useMemo } from 'react'

import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useBookmarkActions } from '@/components/hooks/useBookmarkActions'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useTags } from '@/components/hooks/useTags'
import { sortBookmarks, type BookmarkSort } from '@/lib/bookmarkSort'
import type { Bookmark } from '@/lib/types'
import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'
import Collapsible from '@/components/ui/Collapsible'

import styles from './styles.module.css'

interface PinnedListProps {
  searchQuery: string
  selectedTags: string[]
  selectedCollectionId?: string | null
  sort?: BookmarkSort
  open: boolean
  onOpenChange: (open: boolean) => void
  onEdit?: (bookmark: Bookmark) => void
  onAddTags?: (bookmark: Bookmark) => void
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
}

export default function PinnedList({
  searchQuery,
  selectedTags,
  selectedCollectionId,
  sort = 'manual',
  open,
  onOpenChange,
  onEdit,
  onAddTags,
  selectedIds = new Set(),
  onToggleSelect
}: PinnedListProps) {
  const { bookmarks } = useBookmarks()
  const { togglePin, removeBookmark } = useBookmarkActions()
  const { tags } = useTags()
  const { settings } = useSettings()

  const pinnedBookmarks = useMemo(() => {
    const filtered = filterVisibleBookmarks(bookmarks, {
      tags,
      searchQuery,
      selectedTags,
      collectionId: selectedCollectionId,
      showHidden: settings.showHiddenBookmarks
    }).filter((bookmark) => bookmark.pinned)

    // Pinned rows can't be reordered by hand: 'manual' is the latest edit first
    return sort === 'manual'
      ? filtered.sort((a: Bookmark, b: Bookmark) => b.updated_at - a.updated_at)
      : sortBookmarks(filtered, sort)
  }, [
    bookmarks,
    tags,
    searchQuery,
    selectedTags,
    selectedCollectionId,
    settings.showHiddenBookmarks,
    sort
  ])

  if (pinnedBookmarks.length === 0) {
    return null
  }

  return (
    <div className={styles.component}>
      <Collapsible
        icon={Pin}
        label='Pinned'
        count={pinnedBookmarks.length}
        defaultOpen={open}
        onOpenChange={onOpenChange}
      >
        <div className={styles.list}>
          {pinnedBookmarks.map((bookmark: Bookmark) => (
            <BookmarkRow
              key={bookmark.id}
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
          ))}
        </div>
      </Collapsible>
    </div>
  )
}
