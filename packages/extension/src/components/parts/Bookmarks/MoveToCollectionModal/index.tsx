import { useEffect, useState } from 'react'

import { useBookmarkActions } from '@/components/hooks/useBookmarkActions'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'

import Button from '@/components/ui/Button'
import CollectionSelect from '@/components/ui/CollectionSelect'
import { Dialog } from '@/components/ui/Dialog'

import styles from './styles.module.css'

interface MoveToCollectionModalProps {
  /** The bookmarks to move; null when the dialog is closed */
  bookmarkIds: string[] | null
  onClose: () => void
  onMoved: () => void
}

export default function MoveToCollectionModal({
  bookmarkIds,
  onClose,
  onMoved
}: MoveToCollectionModalProps) {
  const { bookmarks } = useBookmarks()
  const { collections, createCollection } = useCollections()
  const { moveToCollection } = useBookmarkActions()

  const [collectionId, setCollectionId] = useState<string | undefined>()
  const [isMoving, setIsMoving] = useState(false)
  // Kept while the dialog closes, so its title doesn't change on the way out
  const [count, setCount] = useState(0)

  // Start from the collection they share, if any
  useEffect(() => {
    if (!bookmarkIds) return
    setCount(bookmarkIds.length)
    const current = new Set(
      bookmarks
        .filter((b) => bookmarkIds.includes(b.id))
        .map((b) => b.collectionId || undefined)
    )
    setCollectionId(current.size === 1 ? [...current][0] : undefined)
    // Only when it opens: `bookmarks` changes on every render
  }, [bookmarkIds])

  const handleMove = async () => {
    if (!bookmarkIds) return
    setIsMoving(true)
    const moved = await moveToCollection(bookmarkIds, collectionId)
    setIsMoving(false)
    if (moved) onMoved()
  }

  return (
    <Dialog
      title={`Move ${count} bookmark${count === 1 ? '' : 's'}`}
      open={bookmarkIds !== null}
      onClose={() => !isMoving && onClose()}
      width={380}
      showCloseButton={false}
    >
      <div className={styles.component}>
        <CollectionSelect
          collections={collections}
          value={collectionId}
          onChange={setCollectionId}
          onCreateCollection={(name) => createCollection({ name })}
        />
        <div className={styles.actions}>
          <Button
            type='button'
            variant='ghost'
            color='light'
            onClick={onClose}
            disabled={isMoving}
          >
            Cancel
          </Button>
          <Button type='button' onClick={handleMove} disabled={isMoving}>
            {isMoving ? 'Moving…' : 'Move'}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
