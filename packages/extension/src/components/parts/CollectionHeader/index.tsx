import { Inbox, Library, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useChoose } from '@/components/hooks/providers/useConfirmProvider'
import { useDeleteCollection } from '@/components/hooks/providers/useDeleteWithUndoProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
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
  const { collections, updateCollection } = useCollections()
  const { settings } = useSettings()
  const toast = useToast()
  const choose = useChoose()
  const deleteCollection = useDeleteCollection()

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
    const inside = bookmarks.filter((b) => b.collectionId === collection.id)
    // Hidden ones are never trashed, nor given away, while they are not shown
    const shown = inside.filter(
      (b) => settings.showHiddenBookmarks || !b.hidden
    )
    const childCount = collections.filter(
      (c) => c.parentId === collection.id
    ).length

    const choice = await choose({
      title: `Delete the "${collection.name}" collection?`,
      description: [
        shown.length > 0 &&
          `It has ${shown.length} bookmark${shown.length === 1 ? '' : 's'}. Without the collection, they can stay in your library or go to the trash.`,
        childCount > 0 &&
          (childCount === 1
            ? 'The collection inside it moves up one level, with its bookmarks.'
            : `The ${childCount} collections inside it move up one level, with their bookmarks.`),
        !settings.showHiddenBookmarks &&
          'If it has hidden bookmarks, they stay in your library.'
      ]
        .filter(Boolean)
        .join(' '),
      choices:
        shown.length > 0
          ? [
              { value: 'keep', label: 'Keep bookmarks' },
              { value: 'trash', label: 'Move to trash' }
            ]
          : [{ value: 'keep', label: 'Delete collection' }]
    })
    if (!choice) return

    const trashIds = choice === 'trash' ? shown.map((b) => b.id) : []
    if (await deleteCollection(collection.id, trashIds)) onCollectionDeleted?.()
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
        title='Delete collection'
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
