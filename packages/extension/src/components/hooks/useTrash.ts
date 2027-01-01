import { useCallback, useEffect, useMemo, useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import {
  getCleanUpTime,
  isExpired,
  removeFromTrash,
  restoreBookmarks
} from '@/lib/trash'
import type { TrashedBookmark } from '@/lib/types'

/**
 * The trash as the user may see it: hidden bookmarks only while hidden ones are
 * shown, and none that has expired, which the next save removes.
 */
export function useTrash() {
  const { manifest, save } = useManifest()
  const { settings } = useSettings()

  const [cleanUpTime, setCleanUpTime] = useState(0)
  useEffect(() => {
    let cancelled = false
    void getCleanUpTime().then((time) => {
      if (!cancelled) setCleanUpTime(time)
    })
    return () => {
      cancelled = true
    }
  }, [manifest])

  const trash = useMemo(
    () =>
      (manifest?.trash ?? []).filter(
        (entry) =>
          (settings.showHiddenBookmarks || !entry.hidden) &&
          !isExpired(entry, cleanUpTime)
      ),
    [manifest, settings.showHiddenBookmarks, cleanUpTime]
  )

  const restoreFromTrash = useCallback(
    async (bookmarks: TrashedBookmark[]) => {
      if (!manifest) return
      await save(restoreBookmarks(manifest, bookmarks))
    },
    [manifest, save]
  )

  const deleteForGood = useCallback(
    async (ids: string[]) => {
      if (!manifest) return
      await save(removeFromTrash(manifest, ids))
    },
    [manifest, save]
  )

  return { trash, restoreFromTrash, deleteForGood }
}
