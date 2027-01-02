import { Pin } from 'lucide-react'
import { useMemo } from 'react'

import { useNearRows } from '@/components/hooks/useNearRows'
import { useTags } from '@/components/hooks/useTags'
import { sortBookmarks, type BookmarkSort } from '@/lib/bookmarkSort'
import type { Bookmark } from '@/lib/types'

import LibraryRow, {
  useRowActions
} from '@/components/parts/Bookmarks/LibraryRow'
import Collapsible from '@/components/ui/Collapsible'

import styles from './styles.module.css'

interface PinnedListProps {
  /** What the library shows, those that are not pinned included */
  bookmarks: Bookmark[]
  sort?: BookmarkSort
  open: boolean
  onOpenChange: (open: boolean) => void
  onEdit?: (bookmark: Bookmark) => void
  onAddTags?: (bookmark: Bookmark) => void
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
}

export default function PinnedList({
  bookmarks,
  sort = 'manual',
  open,
  onOpenChange,
  onEdit,
  onAddTags,
  selectedIds = new Set(),
  onToggleSelect
}: PinnedListProps) {
  const { tags } = useTags()
  const actions = useRowActions({
    onEdit,
    onAddTags,
    selectedIds,
    onToggleSelect
  })

  const pinnedBookmarks = useMemo(() => {
    const filtered = bookmarks.filter((bookmark) => bookmark.pinned)

    // Pinned rows can't be reordered by hand: 'manual' is the latest edit first
    return sort === 'manual'
      ? filtered.sort((a: Bookmark, b: Bookmark) => b.updated_at - a.updated_at)
      : sortBookmarks(filtered, sort)
  }, [bookmarks, sort])
  const { listRef, shownRows, isNear } = useNearRows(pinnedBookmarks)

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
        <div ref={listRef} className={styles.list}>
          {shownRows.map((bookmark: Bookmark, index) => (
            <LibraryRow
              key={bookmark.id}
              bookmark={bookmark}
              tags={tags}
              selected={selectedIds.has(bookmark.id)}
              isLight={!isNear(index)}
              actions={actions}
            />
          ))}
        </div>
      </Collapsible>
    </div>
  )
}
