import { filterBookmarks } from '@/lib/bookmarkUtils'
import type { Bookmark, Tag } from '@/lib/types'

export type VisibleBookmarksOptions = {
  tags: Tag[]
  searchQuery: string
  /** Tag ids, or 'unsorted' for bookmarks without tags */
  selectedTags: string[]
  /** Collection id, 'uncategorized', or null for every collection */
  collectionId: string | null | undefined
  showHidden: boolean
}

/**
 * The bookmarks the library shows for the current filters, pinned ones
 * included, in their original order. The lists and the selection must all use
 * this: bulk actions may only reach rows the user can see.
 */
export function filterVisibleBookmarks(
  bookmarks: Bookmark[],
  {
    tags,
    searchQuery,
    selectedTags,
    collectionId,
    showHidden
  }: VisibleBookmarksOptions
): Bookmark[] {
  const matchesTags = (bookmark: Bookmark) => {
    if (selectedTags.length === 0) return true
    if (selectedTags.includes('unsorted')) return bookmark.tags.length === 0
    // Every selected tag: adding a tag narrows the results
    return selectedTags.every((tagId) => bookmark.tags.includes(tagId))
  }

  const matchesCollection = (bookmark: Bookmark) => {
    if (!collectionId) return true
    if (collectionId === 'uncategorized') return !bookmark.collectionId
    return bookmark.collectionId === collectionId
  }

  return filterBookmarks(bookmarks, tags, searchQuery).filter(
    (bookmark) =>
      (showHidden || !bookmark.hidden) &&
      matchesTags(bookmark) &&
      matchesCollection(bookmark)
  )
}
