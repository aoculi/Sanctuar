import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef
} from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import {
  planCollectionDelete,
  undoCollectionDelete,
  type CollectionDelete
} from '@/lib/collectionDelete'
import { describeFailure } from '@/lib/errors'
import { recoverFocus } from '@/lib/focus'
import { getDeletionTime } from '@/lib/trash'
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

/**
 * @param trashIds - Its bookmarks to move to the trash. The others are kept
 * @returns false when it failed; the user has been told why
 */
type DeleteCollection = (id: string, trashIds: string[]) => Promise<boolean>

const DeleteCollectionContext = createContext<DeleteCollection | null>(null)

/** Delete a collection, and offer to undo it. Does not ask first. */
export function useDeleteCollection() {
  const context = useContext(DeleteCollectionContext)
  if (!context) {
    throw new Error(
      'useDeleteCollection must be used within a DeleteWithUndoProvider'
    )
  }
  return context
}

const focusMain = () =>
  recoverFocus(() =>
    document.querySelector<HTMLElement>('[data-bookmarks-main]')
  )

/**
 * A provider, since "Undo" has to work after what started the delete is gone:
 * the bulk actions leave the page with the last bookmark.
 */
export function DeleteWithUndoProvider({ children }: { children: ReactNode }) {
  const { bookmarks, deleteBookmarks, undeleteBookmarks } = useBookmarks()
  const { manifest, save } = useManifest()
  const toast = useToast()
  const latest = useLatest({
    bookmarks,
    deleteBookmarks,
    undeleteBookmarks,
    manifest,
    save
  })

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
        toast.error(describeFailure('Undo failed', error), {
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
        toast.error(describeFailure(`Failed to delete ${what}`, error), {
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

  const undoCollection = useCallback(
    async (deleted: CollectionDelete) => {
      const { manifest, save } = latest.current
      if (!manifest) return
      try {
        await save(undoCollectionDelete(manifest, deleted))
        if (!isMounted.current) return
        toast.success('Collection restored', { group: TRASH_TOASTS })
        focusMain()
      } catch (error) {
        if (!isMounted.current) return
        toast.error(describeFailure('Undo failed', error), {
          group: TRASH_TOASTS,
          action: {
            label: 'Try again',
            onClick: () => void undoCollection(deleted)
          }
        })
      }
    },
    [latest, toast]
  )

  const deleteCollection = useCallback<DeleteCollection>(
    async (id, trashIds) => {
      const now = await getDeletionTime()
      const { manifest, save } = latest.current
      if (!manifest) return false
      let deleted: CollectionDelete
      try {
        deleted = planCollectionDelete(manifest, id, new Set(trashIds), now)
        await save(deleted.manifest)
        if (!isMounted.current) return true
      } catch (error) {
        if (!isMounted.current) return false
        toast.error(describeFailure('Failed to delete', error), {
          group: TRASH_TOASTS
        })
        return false
      }
      const count = deleted.trashedCount
      toast.success(
        count === 0
          ? 'Collection deleted'
          : `Collection deleted, with ${count} bookmark${count === 1 ? '' : 's'}`,
        {
          group: TRASH_TOASTS,
          duration: UNDO_DURATION_MS,
          action: {
            label: 'Undo',
            isUndo: true,
            onClick: () => void undoCollection(deleted)
          }
        }
      )
      focusMain()
      return true
    },
    [latest, toast, undoCollection]
  )

  return (
    <DeleteWithUndoContext.Provider value={deleteWithUndo}>
      <DeleteCollectionContext.Provider value={deleteCollection}>
        {children}
      </DeleteCollectionContext.Provider>
    </DeleteWithUndoContext.Provider>
  )
}
