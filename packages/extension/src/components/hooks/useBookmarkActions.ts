import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useDeleteWithUndo } from '@/components/hooks/providers/useDeleteWithUndoProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
import { recoverFocus } from '@/lib/focus'
import { TRASH_DAYS } from '@/lib/trash'
import type { Bookmark } from '@/lib/types'

// API errors are plain objects, not Error instances
const errorText = (error: unknown) =>
  (error as Error | undefined)?.message || 'Unknown error'

const plural = (count: number) => `${count} bookmark${count === 1 ? '' : 's'}`

const findRows = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-bookmark-row]'))

/** What the user can do with the bookmarks of a list, messages included */
export function useBookmarkActions() {
  const { bookmarks, updateBookmark, updateBookmarks } = useBookmarks()
  const { collections } = useCollections()
  const toast = useToast()
  const confirm = useConfirm()
  const deleteWithUndo = useDeleteWithUndo()

  const togglePin = async (bookmark: Bookmark) => {
    try {
      await updateBookmark(bookmark.id, { pinned: !bookmark.pinned })
      // The row moved to the other list
      recoverFocus(() => {
        const row = findRows().find(
          (row) => row.dataset.bookmarkRow === bookmark.id
        )
        const link = row?.querySelector<HTMLElement>('a')
        // Far from the screen, a row gets its buttons once it has the focus
        const toPin = (framesLeft: number) => {
          const pin = row?.querySelector<HTMLElement>('[data-action="pin"]')
          if (pin) pin.focus()
          else if (framesLeft > 0 && document.activeElement === link) {
            requestAnimationFrame(() => toPin(framesLeft - 1))
          }
        }
        link?.focus()
        toPin(30)
        return null
      })
    } catch (error) {
      toast.error(`Failed to update bookmark: ${errorText(error)}`)
    }
  }

  const removeBookmark = async (bookmark: Bookmark) => {
    const confirmed = await confirm({
      title: 'Delete this bookmark?',
      description: `${bookmark.title || bookmark.url}\nYou can restore it from the trash for ${TRASH_DAYS} days.`,
      confirmLabel: 'Delete bookmark'
    })
    if (!confirmed) return

    const index = findRows().findIndex(
      (row) => row.dataset.bookmarkRow === bookmark.id
    )
    if (!(await deleteWithUndo([bookmark.id]))) return
    recoverFocus(() => {
      const rows = findRows()
      const next = rows[Math.min(index, rows.length - 1)]
      return (
        next?.querySelector<HTMLElement>('a') ??
        next?.querySelector<HTMLElement>('input') ??
        document.querySelector<HTMLElement>('[data-bookmarks-main]')
      )
    })
  }

  /**
   * @param collectionId - undefined takes them out of their collection
   * @returns false when it failed; the user has been told why
   */
  const moveToCollection = async (
    ids: string[],
    collectionId: string | undefined
  ): Promise<boolean> => {
    const target = collections.find((c) => c.id === collectionId)
    const name = target ? `"${target.name}"` : 'Uncategorized'

    const idSet = new Set(ids)
    const toMove = bookmarks.filter(
      (b) => idSet.has(b.id) && (b.collectionId || undefined) !== collectionId
    )
    if (toMove.length === 0) {
      toast.info(`Already in ${name}`)
      return true
    }

    try {
      await updateBookmarks(
        toMove.map((b) => b.id),
        { collectionId }
      )
      toast.success(`Moved ${plural(toMove.length)} to ${name}`)
      return true
    } catch (error) {
      toast.error(`Failed to move: ${errorText(error)}`)
      return false
    }
  }

  return { togglePin, removeBookmark, moveToCollection }
}
