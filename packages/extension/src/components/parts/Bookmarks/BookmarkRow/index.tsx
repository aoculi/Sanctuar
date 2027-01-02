import { Edit, Globe, Pin, PinOff, Plus, Trash2 } from 'lucide-react'
import { useMemo } from 'react'

import { setDraggedBookmarks } from '@/lib/bookmarkDrag'
import { createTagMap, getTagNameFromMap } from '@/lib/bookmarkUtils'
import type { Bookmark, Tag } from '@/lib/types'
import { getIconUrl } from '@/lib/icons'
import { getHostname } from '@/lib/utils'
import { isBookmarklet } from '@/lib/validation'

import TagItem from '@/components/parts/Tags/TagItem'
import ActionBtn from '@/components/ui/ActionBtn'
import { Checkbox } from '@/components/ui/Checkbox'

import styles from './styles.module.css'

interface BookmarkRowProps {
  bookmark: Bookmark
  tags: Tag[]
  onAddTags?: () => void
  onTogglePin?: () => void
  onEdit?: () => void
  onDelete?: () => void
  /** Bookmarks that move when this row is dragged; only this one by default */
  getDragIds?: () => string[]
  selected?: boolean
  onToggleSelect?: () => void
}

export default function BookmarkRow({
  bookmark,
  tags,
  onAddTags,
  onTogglePin,
  onEdit,
  onDelete,
  getDragIds,
  selected = false,
  onToggleSelect
}: BookmarkRowProps) {
  const tagMap = useMemo(() => createTagMap(tags), [tags])
  const hostname = getHostname(bookmark.url)
  const faviconUrl = getIconUrl(bookmark.picture, bookmark.url)

  const bookmarkTags = useMemo(() => {
    return bookmark.tags
      .map((tagId) => {
        const tagName = getTagNameFromMap(tagId, tagMap)
        return { id: tagId, name: tagName }
      })
      .slice(0, 3)
  }, [bookmark.tags, tagMap])

  const remainingTags = bookmark.tags.length - 3

  const handleDragStart = (e: React.DragEvent) => {
    setDraggedBookmarks(e.dataTransfer, getDragIds?.() ?? [bookmark.id])
  }

  const title = bookmark.title || '(Untitled)'
  // Saved by an earlier version: the browser won't run it from here
  const isBlocked = isBookmarklet(bookmark.url)

  const content = (
    <>
      <div className={styles.favicon}>
        {faviconUrl ? (
          <img
            src={faviconUrl}
            alt=''
            width={16}
            height={16}
            onError={(e) => {
              e.currentTarget.style.display = 'none'
            }}
          />
        ) : (
          <Globe size={16} className={styles.faviconPlaceholder} />
        )}
      </div>

      <div className={styles.info}>
        <span className={styles.title}>{title}</span>
        <span className={styles.domain}>
          {isBlocked ? "Bookmarklet, can't be opened from here" : hostname}
        </span>
      </div>
    </>
  )

  return (
    <div
      className={`${styles.wrapper} ${selected ? styles.selected : ''}`}
      data-bookmark-row={bookmark.id}
      draggable
      onDragStart={handleDragStart}
    >
      <div className={styles.leftSection}>
        <div className={styles.checkboxWrapper}>
          <Checkbox
            checked={selected}
            onChange={onToggleSelect}
            aria-label={`Select ${title}`}
          />
        </div>
      </div>

      <div className={styles.component}>
        {/* Its click area covers the whole row, under the buttons */}
        {isBlocked ? (
          <div className={styles.main}>{content}</div>
        ) : (
          <a
            href={bookmark.url}
            target='_blank'
            rel='noopener noreferrer'
            className={`${styles.main} ${styles.link}`}
          >
            {content}
          </a>
        )}

        <div className={styles.rightSection}>
          <div className={styles.tags}>
            {bookmarkTags.map((tag) => (
              <TagItem
                key={tag.id}
                tagId={tag.id}
                tagName={tag.name}
                tags={tags}
                size='small'
              />
            ))}
            {remainingTags > 0 && (
              <span className={styles.tagMore}>+{remainingTags}</span>
            )}
          </div>

          <div className={styles.actions}>
            <ActionBtn
              icon={Plus}
              label='Tags'
              size='sm'
              onClick={onAddTags}
              title='Add tags'
              aria-label={`Add tags to ${title}`}
            />
            <ActionBtn
              icon={bookmark.pinned ? PinOff : Pin}
              active={bookmark.pinned}
              size='sm'
              onClick={onTogglePin}
              title={bookmark.pinned ? 'Unpin' : 'Pin'}
              aria-label={`${bookmark.pinned ? 'Unpin' : 'Pin'} ${title}`}
              data-action='pin'
            />
            <ActionBtn
              icon={Edit}
              size='sm'
              onClick={onEdit}
              title='Edit'
              aria-label={`Edit ${title}`}
            />
            <ActionBtn
              icon={Trash2}
              danger
              size='sm'
              onClick={onDelete}
              title='Delete'
              aria-label={`Delete ${title}`}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
