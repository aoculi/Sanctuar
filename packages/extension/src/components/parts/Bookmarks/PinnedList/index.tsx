import { Pin } from 'lucide-react'
import { useMemo } from 'react'

import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useTags } from '@/components/hooks/useTags'
import type { Bookmark } from '@/lib/types'
import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'
import Collapsible from '@/components/ui/Collapsible'

import styles from './styles.module.css'

interface PinnedListProps {
  searchQuery: string
  selectedTags: string[]
  selectedCollectionId?: string | null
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
  open,
  onOpenChange,
  onEdit,
  onAddTags,
  selectedIds = new Set(),
  onToggleSelect
}: PinnedListProps) {
  const { bookmarks, updateBookmark, deleteBookmark } = useBookmarks()
  const { tags } = useTags()
  const { settings } = useSettings()
  const { setFlash } = useNavigation()

  const pinnedBookmarks = useMemo(() => {
    const filtered = filterVisibleBookmarks(bookmarks, {
      tags,
      searchQuery,
      selectedTags,
      collectionId: selectedCollectionId,
      showHidden: settings.showHiddenBookmarks
    }).filter((bookmark) => bookmark.pinned)

    return filtered.sort(
      (a: Bookmark, b: Bookmark) => b.updated_at - a.updated_at
    )
  }, [
    bookmarks,
    tags,
    searchQuery,
    selectedTags,
    selectedCollectionId,
    settings.showHiddenBookmarks
  ])

  const handleTogglePin = async (bookmark: Bookmark) => {
    try {
      await updateBookmark(bookmark.id, { pinned: !bookmark.pinned })
    } catch (error) {
      setFlash(`Failed to update bookmark: ${(error as Error).message}`)
      setTimeout(() => setFlash(null), 5000)
    }
  }

  const handleDelete = async (id: string) => {
    if (confirm('Are you sure you want to delete this bookmark?')) {
      try {
        await deleteBookmark(id)
      } catch (error) {
        setFlash(`Failed to delete bookmark: ${(error as Error).message}`)
        setTimeout(() => setFlash(null), 5000)
      }
    }
  }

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
              onTogglePin={() => handleTogglePin(bookmark)}
              onEdit={onEdit ? () => onEdit(bookmark) : undefined}
              onDelete={() => handleDelete(bookmark.id)}
              onAddTags={onAddTags ? () => onAddTags(bookmark) : undefined}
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
