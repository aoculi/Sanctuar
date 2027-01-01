import { useCallback, useEffect, useMemo, useState } from 'react'

import type { Bookmark } from '@/lib/types'

/**
 * Selection for bulk actions. It only ever contains visible bookmarks: when a
 * filter hides a selected bookmark, it is unselected and stays so.
 *
 * @param visibleBookmarks - The bookmarks the lists currently show
 */
export function useBookmarkSelection(visibleBookmarks: Bookmark[]) {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())

  // Computed during render, so a bulk action can never see a hidden bookmark,
  // not even before the effect below has run
  const selectedIds = useMemo(
    () =>
      new Set(
        visibleBookmarks.map((b) => b.id).filter((id) => checkedIds.has(id))
      ),
    [visibleBookmarks, checkedIds]
  )

  useEffect(() => {
    if (selectedIds.size !== checkedIds.size) setCheckedIds(selectedIds)
  }, [selectedIds, checkedIds])

  const handleToggleSelect = useCallback((id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])

  const handleSelectAll = useCallback(() => {
    setCheckedIds(
      selectedIds.size === visibleBookmarks.length
        ? new Set()
        : new Set(visibleBookmarks.map((b) => b.id))
    )
  }, [selectedIds, visibleBookmarks])

  const handleClearSelection = useCallback(() => {
    setCheckedIds(new Set())
  }, [])

  return {
    selectedIds,
    handleToggleSelect,
    handleSelectAll,
    handleClearSelection
  }
}
