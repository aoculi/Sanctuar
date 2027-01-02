import { useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import { normalizeUrl } from '@/lib/utils'

import BookmarkForm, {
  type BookmarkFormData
} from '@/components/parts/Bookmarks/BookmarkForm'
import { Dialog } from '@/components/ui/Dialog'

interface BookmarkCreateModalProps {
  open: boolean
  onClose: () => void
  /** Collection picked when the form opens */
  collectionId?: string
}

export default function BookmarkCreateModal({
  open,
  onClose,
  collectionId
}: BookmarkCreateModalProps) {
  const { bookmarks, addBookmark } = useBookmarks()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ addBookmark })
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleSubmit = async (data: BookmarkFormData) => {
    const url = normalizeUrl(data.url)
    const existing = bookmarks.find((b) => normalizeUrl(b.url) === url)
    if (existing) {
      const confirmed = await confirm({
        title: 'You already saved this page',
        description: `It is in your bookmarks as "${existing.title}"${
          existing.hidden ? ', which is hidden' : ''
        }.`,
        confirmLabel: 'Save it again'
      })
      if (!confirmed) return
    }

    setIsSubmitting(true)
    try {
      await latest.current.addBookmark({
        url: data.url,
        title: data.title,
        note: data.note,
        description: data.description || undefined,
        picture: data.picture,
        tags: data.tags,
        collectionId: data.collectionId,
        hidden: data.hidden,
        pinned: false
      })
      toast.success('Bookmark saved')
      onClose()
    } catch (error) {
      // The form stays open with what was typed
      toast.error(
        `Failed to save bookmark: ${(error as Error).message ?? 'Unknown error'}`
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Dialog
      title='Add Bookmark'
      open={open}
      onClose={onClose}
      width={420}
      showCloseButton={false}
    >
      <BookmarkForm
        initialData={{ url: '', collectionId }}
        onSubmit={handleSubmit}
        onCancel={onClose}
        isSubmitting={isSubmitting}
        submitLabel='Save'
      />
    </Dialog>
  )
}
