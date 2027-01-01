import { useCallback, useEffect, useRef, useState } from 'react'

import {
  DEFAULT_BOOKMARK_SORT,
  isBookmarkSort,
  type BookmarkSort
} from '@/lib/bookmarkSort'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem, setStorageItem } from '@/lib/storage'

/** How the library lists are sorted, remembered on this device */
export function useLibrarySort() {
  const [sort, setSortState] = useState<BookmarkSort>(DEFAULT_BOOKMARK_SORT)
  const hasChosen = useRef(false)

  useEffect(() => {
    getStorageItem<string>(STORAGE_KEYS.LIBRARY_SORT)
      .then((saved) => {
        if (!hasChosen.current && isBookmarkSort(saved)) setSortState(saved)
      })
      .catch(() => {})
  }, [])

  const setSort = useCallback((next: BookmarkSort) => {
    hasChosen.current = true
    setSortState(next)
    // Only a preference: the list is sorted even if it can't be remembered
    setStorageItem(STORAGE_KEYS.LIBRARY_SORT, next).catch(() => {})
  }, [])

  return [sort, setSort] as const
}
