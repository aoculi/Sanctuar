import { Inbox, Library, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
import { useLatest } from '@/components/hooks/useLatest'
import { describeFailure } from '@/lib/errors'
import { recoverFocus } from '@/lib/focus'

import ActionBtn from '@/components/ui/ActionBtn'
import { getIconByName } from '@/components/ui/IconPicker'
import IconPickerModal from '@/components/ui/IconPickerModal'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface CollectionHeaderProps {
  collectionId: string | null
  onCollectionDeleted?: () => void
}

export default function CollectionHeader({
  collectionId,
  onCollectionDeleted
}: CollectionHeaderProps) {
  const { bookmarks } = useBookmarks()
  const { collections, updateCollection, deleteCollection } = useCollections()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ deleteCollection })

  // With its collection: a name that could not be saved stays here, and must
  // not end up on the next collection that is opened
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(
    null
  )
  const isEditingName = !!editing && editing.id === collectionId
  const [isIconModalOpen, setIsIconModalOpen] = useState(false)
  const isSavingName = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLButtonElement>(null)

  const collection = collectionId
    ? collections.find((c) => c.id === collectionId)
    : null

  useEffect(() => {
    if (isEditingName && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditingName])

  // Special case for "all" (no filter)
  if (!collectionId || collectionId === 'all') {
    return (
      <div className={styles.component}>
        <div className={styles.content}>
          <Library size={18} strokeWidth={2} className={styles.icon} />
          <Text as='span' size='3' weight='medium'>
            All Bookmarks
          </Text>
        </div>
      </div>
    )
  }

  // Special case for uncategorized
  if (collectionId === 'uncategorized') {
    return (
      <div className={styles.component}>
        <div className={styles.content}>
          <Inbox size={18} strokeWidth={2} className={styles.icon} />
          <Text as='span' size='3' weight='medium'>
            Uncategorized
          </Text>
        </div>
      </div>
    )
  }

  if (!collection) {
    return null
  }

  // Check if collection has bookmarks
  const hasBookmarks = bookmarks.some((b) => b.collectionId === collectionId)

  // Check if collection has children
  const hasChildren = collections.some((c) => c.parentId === collectionId)

  const canDelete = !hasBookmarks && !hasChildren

  const Icon = getIconByName(collection.icon)

  const startEditing = () => {
    setEditing({ id: collection.id, name: collection.name })
  }

  const saveEditing = async () => {
    // Leaving the field after Enter must not save twice
    if (isSavingName.current) return
    const trimmedName = editing?.name.trim()
    if (!trimmedName || trimmedName === collection.name) {
      cancelEditing()
      return
    }
    isSavingName.current = true
    try {
      await updateCollection(collection.id, { name: trimmedName })
      // Unless more was typed meanwhile
      setEditing((now) => (now?.name.trim() === trimmedName ? null : now))
    } catch (error) {
      // The field stays open with the name, to try again
      toast.error(describeFailure('Failed to update collection', error))
    } finally {
      isSavingName.current = false
    }
  }

  const cancelEditing = () => {
    setEditing(null)
  }

  const handleKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      await saveEditing()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelEditing()
    } else {
      return
    }
    // The field is replaced by the name, unless it could not be saved
    recoverFocus(() => nameRef.current)
  }

  const handleIconChange = async (icon: string | undefined) => {
    try {
      await updateCollection(collection.id, { icon })
    } catch (error) {
      toast.error(describeFailure('Failed to update icon', error))
    }
    setIsIconModalOpen(false)
  }

  const handleDelete = async () => {
    if (!canDelete) return

    const confirmed = await confirm({
      title: `Delete the "${collection.name}" collection?`,
      confirmLabel: 'Delete collection'
    })
    if (!confirmed) return

    try {
      await latest.current.deleteCollection(collection.id)
      onCollectionDeleted?.()
      toast.success('Collection deleted')
    } catch (error) {
      toast.error(describeFailure('Failed to delete', error))
    }
  }

  return (
    <div className={styles.component}>
      <div className={styles.content}>
        <button
          type='button'
          className={styles.iconButton}
          onClick={() => setIsIconModalOpen(true)}
          title='Change icon'
          aria-label='Change icon'
        >
          <Icon size={18} strokeWidth={2} className={styles.icon} />
        </button>
        {isEditingName ? (
          <input
            ref={inputRef}
            type='text'
            className={styles.input}
            aria-label='Collection name'
            value={editing.name}
            onChange={(e) =>
              setEditing({ id: collection.id, name: e.target.value })
            }
            onKeyDown={handleKeyDown}
            onBlur={saveEditing}
          />
        ) : (
          <button
            ref={nameRef}
            type='button'
            className={styles.name}
            onClick={startEditing}
            title='Rename'
            aria-label={`Rename ${collection.name}`}
          >
            <Text as='span' size='3' weight='medium'>
              {collection.name}
            </Text>
          </button>
        )}
      </div>
      <ActionBtn
        icon={Trash2}
        size='sm'
        onClick={handleDelete}
        title={
          canDelete
            ? 'Delete collection'
            : hasBookmarks
              ? 'Cannot delete: has bookmarks'
              : 'Cannot delete: has sub-collections'
        }
        disabled={!canDelete}
      />
      <IconPickerModal
        open={isIconModalOpen}
        onClose={() => setIsIconModalOpen(false)}
        value={collection.icon}
        onChange={handleIconChange}
      />
    </div>
  )
}
