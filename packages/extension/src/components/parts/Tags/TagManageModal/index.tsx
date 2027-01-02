import { Edit, Pin, PinOff, Search, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import { useTags } from '@/components/hooks/useTags'
import { describeFailure } from '@/lib/errors'
import type { Bookmark, Tag } from '@/lib/types'

import TagItem from '@/components/parts/Tags/TagItem'
import ActionBtn from '@/components/ui/ActionBtn'
import { Dialog } from '@/components/ui/Dialog'
import Input from '@/components/ui/Input'
import Text from '@/components/ui/Text'
import TagEditForm from './TagEditForm'

import styles from './styles.module.css'

interface TagManageModalProps {
  open: boolean
  onClose: () => void
  bookmark?: Bookmark | null
  bookmarkIds?: string[]
}

export default function TagManageModal({
  open,
  onClose,
  bookmark,
  bookmarkIds
}: TagManageModalProps) {
  const { tags, createTag, deleteTag, togglePinTag } = useTags()
  const { updateBookmark, setTagOnBookmarks, bookmarks } = useBookmarks()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ deleteTag })

  const [searchQuery, setSearchQuery] = useState('')
  const [editingTag, setEditingTag] = useState<Tag | null>(null)

  const isBulkMode = bookmarkIds && bookmarkIds.length > 0

  // Get latest bookmark data for single bookmark mode
  const currentBookmark = useMemo(() => {
    if (!bookmark) return null
    return bookmarks.find((b: Bookmark) => b.id === bookmark.id) || bookmark
  }, [bookmark, bookmarks])

  // Get all bookmarks for bulk mode
  const bulkBookmarks = useMemo(() => {
    if (!isBulkMode) return []
    return bookmarks.filter((b: Bookmark) => bookmarkIds.includes(b.id))
  }, [isBulkMode, bookmarkIds, bookmarks])

  // Filter tags by search
  const filteredTags = useMemo(() => {
    if (!searchQuery.trim()) return tags

    const query = searchQuery.toLowerCase().trim()
    return tags.filter((tag: Tag) => tag.name.toLowerCase().includes(query))
  }, [tags, searchQuery])

  const isTagSelected = (tagId: string): boolean => {
    if (isBulkMode) {
      // In bulk mode, tag is selected if ALL bookmarks have it
      return bulkBookmarks.length > 0 && bulkBookmarks.every((b: Bookmark) => b.tags.includes(tagId))
    }
    return currentBookmark?.tags.includes(tagId) ?? false
  }

  const handleTagClick = async (tag: Tag) => {
    if (isBulkMode) {
      try {
        await setTagOnBookmarks(bookmarkIds, tag.id, !isTagSelected(tag.id))
      } catch (error) {
        toast.error(describeFailure('Failed to update tags', error))
      }
      return
    }

    if (!currentBookmark) return

    const isSelected = isTagSelected(tag.id)
    const newTags = isSelected
      ? currentBookmark.tags.filter((id) => id !== tag.id)
      : [...currentBookmark.tags, tag.id]

    try {
      await updateBookmark(currentBookmark.id, { tags: newTags })
    } catch (error) {
      toast.error(describeFailure('Failed to update tags', error))
    }
  }

  const handleDelete = async (tag: Tag) => {
    const count = bookmarks.filter((b: Bookmark) =>
      b.tags.includes(tag.id)
    ).length

    const confirmed = await confirm({
      title: `Delete tag "${tag.name}"?`,
      description:
        count === 0
          ? undefined
          : `It will be removed from ${count} bookmark${count === 1 ? '' : 's'}.`,
      confirmLabel: 'Delete tag'
    })
    if (confirmed) {
      try {
        await latest.current.deleteTag(tag.id)
      } catch (error) {
        toast.error(describeFailure('Failed to delete tag', error))
      }
    }
  }

  const handleTogglePin = async (tag: Tag) => {
    try {
      await togglePinTag(tag.id)
    } catch (error) {
      toast.error(describeFailure('Failed to update tag', error))
    }
  }

  const handleCreateTag = async () => {
    const name = searchQuery.trim()
    if (!name) return

    const existing = tags.find(
      (t: Tag) => t.name.toLowerCase() === name.toLowerCase()
    )

    if (existing) {
      if (isBulkMode) {
        try {
          await setTagOnBookmarks(bookmarkIds, existing.id, true)
        } catch (error) {
          toast.error(describeFailure('Failed to add tag', error))
        }
      } else if (currentBookmark && !isTagSelected(existing.id)) {
        try {
          await updateBookmark(currentBookmark.id, {
            tags: [...currentBookmark.tags, existing.id]
          })
        } catch (error) {
          toast.error(describeFailure('Failed to add tag', error))
        }
      }
      setSearchQuery('')
      return
    }

    try {
      const newTag = await createTag({ name })
      if (isBulkMode && newTag) {
        await setTagOnBookmarks(bookmarkIds, newTag.id, true)
      } else if (currentBookmark && newTag) {
        await updateBookmark(currentBookmark.id, {
          tags: [...currentBookmark.tags, newTag.id]
        })
      }
      setSearchQuery('')
    } catch (error) {
      toast.error(describeFailure('Failed to create tag', error))
    }
  }

  const handleClose = () => {
    setEditingTag(null)
    setSearchQuery('')
    onClose()
  }

  return (
    <Dialog
      title={
        editingTag
          ? 'Edit Tag'
          : isBulkMode
            ? `Add Tags to ${bookmarkIds.length} Bookmarks`
            : bookmark
              ? 'Add Tags to Bookmark'
              : 'Manage Tags'
      }
      open={open}
      onClose={handleClose}
      width={420}
      showCloseButton={false}
    >
      <div className={styles.content}>
        {editingTag ? (
          <TagEditForm tag={editingTag} onClose={() => setEditingTag(null)} />
        ) : (
          <>
            <div className={styles.searchContainer}>
              <Input
                type='text'
                placeholder='Search or create tag...'
                aria-label='Search or create tag'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleCreateTag()}
                size='md'
              >
                <Search size={16} />
              </Input>
            </div>

            <div className={styles.tagsList}>
              {filteredTags.length === 0 ? (
                <div className={styles.emptyState}>
                  <Text size='2' color='light'>
                    {searchQuery.trim()
                      ? 'Press Enter to create tag'
                      : 'No tags yet'}
                  </Text>
                </div>
              ) : (
                filteredTags.map((tag: Tag) => {
                  const selected = isTagSelected(tag.id)
                  const tagItem = (
                    <TagItem
                      tagId={tag.id}
                      tagName={tag.name}
                      tags={tags}
                      size='default'
                    />
                  )
                  return (
                    <div
                      key={tag.id}
                      className={`${styles.tagRow} ${selected ? styles.tagRowSelected : ''} ${isBulkMode || currentBookmark ? styles.tagRowClickable : ''}`}
                      onClick={
                        isBulkMode || currentBookmark ? () => handleTagClick(tag) : undefined
                      }
                    >
                      {isBulkMode || currentBookmark ? (
                        // Its click is handled by the row
                        <button
                          type='button'
                          className={`${styles.tagContent} ${styles.tagToggle}`}
                          aria-pressed={selected}
                        >
                          {tagItem}
                        </button>
                      ) : (
                        <div className={styles.tagContent}>{tagItem}</div>
                      )}
                      <div
                        className={styles.tagActions}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ActionBtn
                          icon={tag.pinned ? PinOff : Pin}
                          size='sm'
                          onClick={() => handleTogglePin(tag)}
                          title={tag.pinned ? 'Unpin tag' : 'Pin tag'}
                          aria-label={`${tag.pinned ? 'Unpin' : 'Pin'} tag ${tag.name}`}
                        />
                        <ActionBtn
                          icon={Edit}
                          size='sm'
                          onClick={() => setEditingTag(tag)}
                          title='Edit tag'
                          aria-label={`Edit tag ${tag.name}`}
                        />
                        <ActionBtn
                          icon={Trash2}
                          size='sm'
                          danger
                          onClick={() => handleDelete(tag)}
                          title='Delete tag'
                          aria-label={`Delete tag ${tag.name}`}
                        />
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
