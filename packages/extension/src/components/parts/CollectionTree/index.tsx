import {
  ExternalLink,
  Inbox,
  Library,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import { useMemo, useState } from 'react'

import { useConfirm } from '@/components/hooks/providers/useConfirmProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarkActions } from '@/components/hooks/useBookmarkActions'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
import { useDragReorder, type DropZone } from '@/components/hooks/useDragReorder'
import { useTrash } from '@/components/hooks/useTrash'
import { getDraggedBookmarks, hasDraggedBookmarks } from '@/lib/bookmarkDrag'
import {
  buildCollectionTree,
  handleCollectionDrop,
  type CollectionTreeNode
} from '@/lib/collectionUtils'
import { describeFailure } from '@/lib/errors'
import { openUrlsInTabs } from '@/lib/tabs'
import { TRASH_ID } from '@/lib/trash'
import type { Bookmark } from '@/lib/types'
import { isWebUrl } from '@/lib/validation'

import ActionBtn from '@/components/ui/ActionBtn'
import { getIconByName } from '@/components/ui/IconPicker'
import Text from '@/components/ui/Text'
import VisuallyHidden from '@/components/ui/VisuallyHidden'

import styles from './styles.module.css'

/** More tabs than this are only opened after a question */
const MAX_TABS_WITHOUT_ASKING = 5

interface CollectionTreeProps {
  selectedCollectionId: string | null
  onSelectCollection: (collectionId: string | null) => void
  /** After bookmarks were dropped on a collection */
  onBookmarksMoved?: (ids: string[]) => void
}

export default function CollectionTree({
  selectedCollectionId,
  onSelectCollection,
  onBookmarksMoved
}: CollectionTreeProps) {
  const { bookmarks } = useBookmarks()
  const { collections, reorderCollections } = useCollections()
  const { settings } = useSettings()
  const { trash } = useTrash()
  const toast = useToast()
  const confirm = useConfirm()

  const {
    draggedId,
    getDropZone,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDragEnd,
    clearDragState,
    isDragging,
    getDropZoneForTarget
  } = useDragReorder<DropZone>({ includeCenter: true })

  // The collection bookmarks are being dragged over ('uncategorized' included)
  const { moveToCollection } = useBookmarkActions()
  const [bookmarkTarget, setBookmarkTarget] = useState<string | null>(null)

  /** Both return false for other drags, such as moving a collection */
  const handleBookmarkDragOver = (e: React.DragEvent, targetId: string) => {
    if (!hasDraggedBookmarks(e.dataTransfer)) return false
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (bookmarkTarget !== targetId) setBookmarkTarget(targetId)
    return true
  }

  const handleBookmarkDrop = (e: React.DragEvent, targetId: string) => {
    if (!hasDraggedBookmarks(e.dataTransfer)) return false
    e.preventDefault()
    setBookmarkTarget(null)
    const ids = getDraggedBookmarks(e.dataTransfer)
    if (ids.length > 0) {
      void moveToCollection(
        ids,
        targetId === 'uncategorized' ? undefined : targetId
      ).then((moved) => moved && onBookmarksMoved?.(ids))
    }
    return true
  }

  const nonPinnedBookmarks = useMemo(() => {
    let filtered = bookmarks.filter((b: Bookmark) => !b.pinned)
    if (!settings.showHiddenBookmarks) {
      filtered = filtered.filter((bookmark) => !bookmark.hidden)
    }
    return filtered
  }, [bookmarks, settings.showHiddenBookmarks])

  const collectionTree = useMemo(
    () => buildCollectionTree(collections, nonPinnedBookmarks, 'updated_at'),
    [collections, nonPinnedBookmarks]
  )

  const uncategorizedCount = useMemo(
    () => nonPinnedBookmarks.filter((b: Bookmark) => !b.collectionId).length,
    [nonPinnedBookmarks]
  )

  const handleDrop = async (e: React.DragEvent, targetId: string) => {
    e.preventDefault()
    if (!draggedId || draggedId === targetId) {
      clearDragState()
      return
    }

    const zone = getDropZone(e)
    const result = handleCollectionDrop(collections, draggedId, targetId, zone)

    if ('error' in result) {
      toast.error(result.error)
      clearDragState()
      return
    }

    try {
      await reorderCollections(result)
    } catch (error) {
      toast.error(describeFailure('Failed to move', error))
    }
    clearDragState()
  }

  const getDropZoneClass = (collectionId: string) => {
    if (bookmarkTarget === collectionId) return styles.dropCenter
    const zone = getDropZoneForTarget(collectionId)
    if (!zone) return ''
    switch (zone) {
      case 'above':
        return styles.dropAbove
      case 'below':
        return styles.dropBelow
      case 'center':
        return styles.dropCenter
      default:
        return ''
    }
  }

  const openAll = async (name: string, urls: string[]) => {
    if (urls.length > MAX_TABS_WITHOUT_ASKING) {
      const confirmed = await confirm({
        title: `Open ${urls.length} tabs?`,
        description: `Each bookmark of "${name}" opens in a tab of its own.`,
        confirmLabel: `Open ${urls.length} tabs`
      })
      if (!confirmed) return
    }
    openUrlsInTabs(urls)
  }

  const renderItem = ({
    id,
    Icon,
    name,
    count,
    depth = 0,
    urls = []
  }: {
    /** Collection id, 'uncategorized', TRASH_ID, or null for all bookmarks */
    id: string | null
    Icon: LucideIcon
    name: string
    count: number
    depth?: number
    /** What "Open all bookmarks" opens */
    urls?: string[]
  }) => {
    const isSelected = selectedCollectionId === id
    return (
      <>
        {/* Its click area covers the whole row, under the other button */}
        <button
          type='button'
          className={styles.item}
          style={{ paddingLeft: `${depth * 16 + 10}px` }}
          aria-current={isSelected ? 'true' : undefined}
          onClick={() => onSelectCollection(isSelected ? null : id)}
        >
          <Icon size={16} strokeWidth={2} className={styles.icon} />
          <Text as='span' size='2' className={styles.name}>
            {name}
          </Text>
          <VisuallyHidden>
            {`, ${count} bookmark${count === 1 ? '' : 's'}`}
          </VisuallyHidden>
        </button>
        {urls.length > 0 && (
          <div className={styles.actions}>
            <ActionBtn
              icon={ExternalLink}
              size='sm'
              onClick={() => openAll(name, urls)}
              title='Open all bookmarks'
              aria-label={`Open all bookmarks of ${name}`}
            />
          </div>
        )}
        <div className={styles.count} aria-hidden='true'>
          <Text as='span' size='1'>
            {count}
          </Text>
        </div>
      </>
    )
  }

  const rowClass = (id: string | null, ...extra: string[]) =>
    [
      styles.itemWrapper,
      selectedCollectionId === id ? styles.itemSelected : '',
      ...extra
    ]
      .filter(Boolean)
      .join(' ')

  const renderNode = (node: CollectionTreeNode, depth: number) => {
    const { id, name, icon } = node.collection

    return (
      <div key={id}>
        <div
          className={rowClass(
            id,
            isDragging(id) ? styles.dragging : '',
            getDropZoneClass(id)
          )}
          draggable
          onDragStart={() => handleDragStart(id)}
          onDragOver={(e) => {
            if (!handleBookmarkDragOver(e, id)) handleDragOver(e, id)
          }}
          onDragLeave={() => {
            setBookmarkTarget(null)
            handleDragLeave()
          }}
          onDrop={(e) => {
            if (!handleBookmarkDrop(e, id)) handleDrop(e, id)
          }}
          onDragEnd={handleDragEnd}
        >
          {renderItem({
            id,
            Icon: getIconByName(icon),
            name,
            count: node.bookmarks.length,
            depth,
            urls: node.bookmarks.map((b) => b.url).filter(isWebUrl)
          })}
        </div>
        {node.children.length > 0 && (
          <div className={styles.children}>
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={styles.component}>
      <div className={styles.header}>
        <Text as='span' size='1' weight='medium' color='light'>
          Collections
        </Text>
      </div>
      <div className={styles.tree}>
        {/* All Bookmarks - shows everything */}
        <div className={rowClass(null)}>
          {renderItem({
            id: null,
            Icon: Library,
            name: 'All Bookmarks',
            count: nonPinnedBookmarks.length
          })}
        </div>
        {collectionTree.map((node) => renderNode(node, 0))}
        {uncategorizedCount > 0 && (
          <div
            className={rowClass(
              'uncategorized',
              getDropZoneClass('uncategorized')
            )}
            onDragOver={(e) => handleBookmarkDragOver(e, 'uncategorized')}
            onDragLeave={() => setBookmarkTarget(null)}
            onDrop={(e) => handleBookmarkDrop(e, 'uncategorized')}
          >
            {renderItem({
              id: 'uncategorized',
              Icon: Inbox,
              name: 'Uncategorized',
              count: uncategorizedCount
            })}
          </div>
        )}
        <div className={rowClass(TRASH_ID)}>
          {renderItem({
            id: TRASH_ID,
            Icon: Trash2,
            name: 'Trash',
            count: trash.length
          })}
        </div>
      </div>
    </div>
  )
}
