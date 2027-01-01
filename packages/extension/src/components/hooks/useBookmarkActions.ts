import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
import { useLatest } from '@/components/hooks/useLatest'
import { recoverFocus } from '@/lib/focus'
import type { Bookmark } from '@/lib/types'

// API errors are plain objects, not Error instances
const errorText = (error: unknown) =>
  (error as Error | undefined)?.message || 'Unknown error'

const plural = (count: number) => `${count} bookmark${count === 1 ? '' : 's'}`

const findRows = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-bookmark-row]'))

/** What the user can do with the bookmarks of a list, messages included */
export function useBookmarkActions() {
  const { bookmarks, updateBookmark, updateBookmarks, deleteBookmark } =
    useBookmarks()
  const { collections } = useCollections()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ deleteBookmark })

  const togglePin = async (bookmark: Bookmark) => {
    try {
      await updateBookmark(bookmark.id, { pinned: !bookmark.pinned })
      // The row moved to the other list
      recoverFocus(() =>
        findRows()
          .find((row) => row.dataset.bookmarkRow === bookmark.id)
          ?.querySelector<HTMLElement>('[data-action="pin"]')
      )
    } catch (error) {
      toast.error(`Failed to update bookmark: ${errorText(error)}`)
    }
  }

  const removeBookmark = async (bookmark: Bookmark) => {
    const confirmed = await confirm({
      title: 'Delete this bookmark?',
      description: bookmark.title || bookmark.url,
      confirmLabel: 'Delete bookmark'
    })
    if (!confirmed) return

    const index = findRows().findIndex(
      (row) => row.dataset.bookmarkRow === bookmark.id
    )
    try {
      await latest.current.deleteBookmark(bookmark.id)
      toast.success('Bookmark deleted')
      recoverFocus(() => {
        const rows = findRows()
        const next = rows[Math.min(index, rows.length - 1)]
        return (
          next?.querySelector<HTMLElement>('a') ??
          next?.querySelector<HTMLElement>('input') ??
          document.querySelector<HTMLElement>('[data-bookmarks-main]')
        )
      })
    } catch (error) {
      toast.error(`Failed to delete bookmark: ${errorText(error)}`)
    }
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
