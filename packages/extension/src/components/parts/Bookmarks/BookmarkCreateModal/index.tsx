import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useConfirmDuplicate } from '@/components/hooks/useConfirmDuplicate'
import { useFormSave } from '@/components/hooks/useFormSave'
import { useLatest } from '@/components/hooks/useLatest'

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
  const { addBookmark } = useBookmarks()
  const confirmDuplicate = useConfirmDuplicate()
  const latest = useLatest({ addBookmark })
  const { isSaving, save, close } = useFormSave(onClose)

  const handleSubmit = async (data: BookmarkFormData) => {
    if (!(await confirmDuplicate(data.url))) return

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
