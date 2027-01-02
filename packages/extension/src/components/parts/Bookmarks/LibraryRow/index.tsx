import { memo } from 'react'

import { useBookmarkActions } from '@/components/hooks/useBookmarkActions'
import { useLatest } from '@/components/hooks/useLatest'
import type { Bookmark, Tag } from '@/lib/types'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'

interface RowHandlers {
  onEdit?: (bookmark: Bookmark) => void
  onAddTags?: (bookmark: Bookmark) => void
  selectedIds: Set<string>
  onToggleSelect?: (id: string) => void
}

/** What the rows of a list can do, in an object that never changes */
export function useRowActions(handlers: RowHandlers) {
  const { togglePin, removeBookmark } = useBookmarkActions()
  return useLatest({ ...handlers, togglePin, removeBookmark })
}

export interface LibraryRowProps {
  bookmark: Bookmark
  tags: Tag[]
  selected: boolean
  isLight: boolean
  actions: ReturnType<typeof useRowActions>
}

/** A row that is only drawn again when something in it changed */
export default memo(function LibraryRow({
  bookmark,
  tags,
  selected,
  isLight,
  actions
}: LibraryRowProps) {
  return (
    <BookmarkRow
      bookmark={bookmark}
      tags={tags}
      selected={selected}
      isLight={isLight}
      onTogglePin={() => actions.current.togglePin(bookmark)}
      onEdit={() => actions.current.onEdit?.(bookmark)}
      onDelete={() => actions.current.removeBookmark(bookmark)}
      onAddTags={() => actions.current.onAddTags?.(bookmark)}
      onToggleSelect={() => actions.current.onToggleSelect?.(bookmark.id)}
      getDragIds={() =>
        actions.current.selectedIds.has(bookmark.id)
          ? [...actions.current.selectedIds]
          : [bookmark.id]
      }
    />
  )
})
