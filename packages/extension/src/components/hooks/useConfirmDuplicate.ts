import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { normalizeUrl } from '@/lib/utils'

/** Before adding a bookmark: false if the page is saved already, and once is enough */
export function useConfirmDuplicate() {
  const { bookmarks } = useBookmarks()
  const confirm = useConfirm()

  return async (pageUrl: string): Promise<boolean> => {
    const url = normalizeUrl(pageUrl)
    const existing = bookmarks.find((b) => normalizeUrl(b.url) === url)
    if (!existing) return true
    return confirm({
      title: 'You already saved this page',
      description: `It is in your bookmarks as "${existing.title}"${
        existing.hidden ? ', which is hidden' : ''
      }.`,
      confirmLabel: 'Save it again'
    })
  }
}
