import { compareManualOrder } from '@/lib/bookmarkUtils'
import type { Bookmark } from '@/lib/types'

export type BookmarkSort = 'manual' | 'newest' | 'oldest' | 'title'

export const BOOKMARK_SORTS: { value: BookmarkSort; label: string }[] = [
  { value: 'manual', label: 'Manual order' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'title', label: 'Title (A to Z)' }
]

export const DEFAULT_BOOKMARK_SORT: BookmarkSort = 'manual'

export function isBookmarkSort(value: unknown): value is BookmarkSort {
  return BOOKMARK_SORTS.some((sort) => sort.value === value)
}

const titleCollator = new Intl.Collator(undefined, {
  sensitivity: 'base',
  numeric: true
})

const comparators: Record<BookmarkSort, (a: Bookmark, b: Bookmark) => number> =
  {
    manual: compareManualOrder,
    newest: (a, b) => b.created_at - a.created_at,
    oldest: (a, b) => a.created_at - b.created_at,
    title: (a, b) => titleCollator.compare(a.title.trim(), b.title.trim())
  }

/**
 * Sorted copy for display. It never touches `order`, so switching to another
 * sort and back leaves the manual order as the user set it.
 */
export function sortBookmarks(
  bookmarks: Bookmark[],
  sort: BookmarkSort
): Bookmark[] {
  return [...bookmarks].sort(
    (a, b) => comparators[sort](a, b) || compareManualOrder(a, b)
  )
}
