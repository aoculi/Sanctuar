import { Edit, Plus, Search, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useLatest } from '@/components/hooks/useLatest'
import { useTags } from '@/components/hooks/useTags'
import { describeFailure } from '@/lib/errors'
import type { Tag } from '@/lib/types'

import TagItem from '@/components/parts/Tags/TagItem'
import TagEditForm from '@/components/parts/Tags/TagManageModal/TagEditForm'
import ActionBtn from '@/components/ui/ActionBtn'
import { Dialog } from '@/components/ui/Dialog'
import Input from '@/components/ui/Input'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface TagsProps {
  searchQuery?: string
  onSearchChange?: (query: string) => void
}

export default function Tags({
  searchQuery: initialSearchQuery = '',
  onSearchChange
}: TagsProps) {
  const { tags, createTag, deleteTag } = useTags()
  const { bookmarks } = useBookmarks()
  const { navigate } = useNavigation()
  const toast = useToast()
  const confirm = useConfirm()
  const latest = useLatest({ deleteTag })

  const [searchQuery, setSearchQuery] = useState(initialSearchQuery)
  const [editingTag, setEditingTag] = useState<Tag | null>(null)

  const filteredTags = useMemo(() => {
    if (!searchQuery.trim()) return tags

    const query = searchQuery.toLowerCase().trim()
    return tags.filter((tag: Tag) => tag.name.toLowerCase().includes(query))
  }, [tags, searchQuery])

  const getBookmarkCount = (tagId: string): number => {
    return bookmarks.filter((b) => b.tags.includes(tagId)).length
  }

  const handleTagClick = (tagId: string) => {
    navigate('/app', { tag: tagId })
  }

  const handleDelete = async (tag: Tag) => {
    const count = getBookmarkCount(tag.id)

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

  const handleCreateTag = async () => {
    const name = searchQuery.trim()
    if (!name) return

    const existing = tags.find(
      (t: Tag) => t.name.toLowerCase() === name.toLowerCase()
    )

    if (existing) {
      toast.error('A tag with this name already exists')
      return
    }

    try {
      await createTag({ name })
      setSearchQuery('')
    } catch (error) {
      toast.error(describeFailure('Failed to create tag', error))
    }
  }

  return (
    <div className={styles.component}>
      <div className={styles.content}>
        <div className={styles.container}>
          <div className={styles.pageHeader}>
            <Text as='h1' size='5' weight='medium'>
              Tags
            </Text>
            <Text size='2' color='light'>
              Manage your tags and click on any tag to view its bookmarks
            </Text>
          </div>

          <div className={styles.searchContainer}>
            <Input
              type='text'
              placeholder='Search or create tag...'
              aria-label='Search or create tag'
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                onSearchChange?.(e.target.value)
              }}
              onKeyDown={(e) => e.key === 'Enter' && handleCreateTag()}
              size='md'
            >
              <Search size={16} />
            </Input>
            {searchQuery.trim() &&
              !tags.find(
                (t: Tag) =>
                  t.name.toLowerCase() === searchQuery.toLowerCase().trim()
              ) && (
                <button
                  type='button'
                  className={styles.createButton}
                  onClick={handleCreateTag}
                >
                  <Plus size={16} />
                  <span>Create "{searchQuery.trim()}"</span>
                </button>
              )}
          </div>

          <div className={styles.tagsList}>
            {filteredTags.length === 0 ? (
              <div className={styles.emptyState}>
                <Text size='2' color='light'>
                  {searchQuery.trim()
                    ? 'No tags found. Press Enter to create one.'
                    : 'No tags yet. Create your first tag above.'}
                </Text>
              </div>
            ) : (
              filteredTags.map((tag: Tag) => {
                const count = getBookmarkCount(tag.id)
                return (
                  <div key={tag.id} className={styles.tagRow}>
                    <button
                      type='button'
                      className={styles.tagContent}
                      onClick={() => handleTagClick(tag.id)}
                    >
                      <TagItem
                        tagId={tag.id}
                        tagName={tag.name}
                        tags={tags}
                        size='default'
                      />
                      <Text size='1' color='light' className={styles.tagCount}>
                        {count} bookmark{count !== 1 ? 's' : ''}
                      </Text>
                    </button>
                    <div className={styles.tagActions}>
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
        </div>
      </div>

      <Dialog
        title='Edit Tag'
        open={!!editingTag}
        onClose={() => setEditingTag(null)}
        width={420}
        showCloseButton={false}
      >
        {editingTag && (
          <TagEditForm tag={editingTag} onClose={() => setEditingTag(null)} />
        )}
      </Dialog>
    </div>
  )
}
