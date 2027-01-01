import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef
} from 'react'

import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import { recoverFocus } from '@/lib/focus'
import type { Bookmark } from '@/lib/types'

/** Messages about the trash: only the last one is still true */
export const TRASH_TOASTS = 'trash'

const UNDO_DURATION_MS = 10_000

/** @returns false when it failed; the user has been told why */
type DeleteWithUndo = (ids: string[]) => Promise<boolean>

const DeleteWithUndoContext = createContext<DeleteWithUndo | null>(null)

/** Move bookmarks to the trash, and offer to undo it. Does not ask first. */
export function useDeleteWithUndo() {
  const context = useContext(DeleteWithUndoContext)
  if (!context) {
    throw new Error(
      'useDeleteWithUndo must be used within a DeleteWithUndoProvider'
    )
  }
  return context
}

// API errors are plain objects, not Error instances
const errorText = (error: unknown) =>
  (error as Error | undefined)?.message || 'Unknown error'

/**
 * A provider, since "Undo" has to work after what started the delete is gone:
 * the bulk actions leave the page with the last bookmark.
 */
export function DeleteWithUndoProvider({ children }: { children: ReactNode }) {
  const { bookmarks, deleteBookmarks, undeleteBookmarks } = useBookmarks()
  const toast = useToast()
  const latest = useLatest({ bookmarks, deleteBookmarks, undeleteBookmarks })

  // Locking the vault unmounts this. The message holds decrypted bookmarks: it
  // must go, and not come after a save that was still running.
  const isMounted = useRef(false)
  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
      toast.clearGroup(TRASH_TOASTS)
    }
  }, [toast])

  const undo = useCallback(
    async (deleted: Bookmark[]) => {
      try {
        await latest.current.undeleteBookmarks(deleted)
        if (!isMounted.current) return
        toast.success(
          deleted.length === 1
            ? 'Bookmark restored'
            : `${deleted.length} bookmarks restored`,
          { group: TRASH_TOASTS }
        )
        // The button that was used is gone
        recoverFocus(() => {
          const row = Array.from(
            document.querySelectorAll<HTMLElement>('[data-bookmark-row]')
          ).find((el) => el.dataset.bookmarkRow === deleted[0]?.id)
          return (
            row?.querySelector<HTMLElement>('a') ??
            row?.querySelector<HTMLElement>('input') ??
            document.querySelector<HTMLElement>('[data-bookmarks-main]')
          )
        })
      } catch (error) {
        if (!isMounted.current) return
        toast.error(`Undo failed: ${errorText(error)}`, {
          group: TRASH_TOASTS,
          action: { label: 'Try again', onClick: () => void undo(deleted) }
        })
      }
    },
    [latest, toast]
  )

  const deleteWithUndo = useCallback<DeleteWithUndo>(
    async (ids) => {
      const idSet = new Set(ids)
      const deleted = latest.current.bookmarks.filter((b) => idSet.has(b.id))
      try {
        await latest.current.deleteBookmarks(ids)
        if (!isMounted.current) return true
      } catch (error) {
        if (!isMounted.current) return false
        const what = ids.length === 1 ? 'bookmark' : 'bookmarks'
        toast.error(`Failed to delete ${what}: ${errorText(error)}`, {
          group: TRASH_TOASTS
        })
        return false
      }
      toast.success(
        ids.length === 1
          ? 'Bookmark deleted'
          : `${ids.length} bookmarks deleted`,
        {
          group: TRASH_TOASTS,
          duration: UNDO_DURATION_MS,
          action: {
            label: 'Undo',
            isUndo: true,
            onClick: () => void undo(deleted)
          }
        }
      )
      return true
    },
    [latest, toast, undo]
  )

  return (
    <DeleteWithUndoContext.Provider value={deleteWithUndo}>
      {children}
    </DeleteWithUndoContext.Provider>
  )
}
