import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useFormSave } from '@/components/hooks/useFormSave'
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
  const confirm = useConfirm()
  const latest = useLatest({ addBookmark })
  const { isSaving, save, close } = useFormSave(onClose)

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

    await save(
      data,
      () =>
        latest.current.addBookmark({
          url: data.url,
          title: data.title,
          note: data.note,
          description: data.description || undefined,
          picture: data.picture,
          tags: data.tags,
          collectionId: data.collectionId,
          hidden: data.hidden,
          pinned: false
        }),
      { done: 'Bookmark saved', failed: 'Failed to save bookmark' }
    )
  }

  return (
    <Dialog
      title='Add Bookmark'
      open={open}
      onClose={close}
      width={420}
      showCloseButton={false}
    >
      <BookmarkForm
        initialData={{ url: '', collectionId }}
        onSubmit={handleSubmit}
        onCancel={close}
        isSubmitting={isSaving}
        submitLabel='Save'
      />
    </Dialog>
  )
}
