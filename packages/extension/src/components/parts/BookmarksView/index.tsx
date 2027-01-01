import { BookmarkPlus } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useBookmarkSelection } from '@/components/hooks/useBookmarkSelection'
import { useLibrarySort } from '@/components/hooks/useLibrarySort'
import { useTagManageModal } from '@/components/hooks/useTagManageModal'
import { TRASH_ID } from '@/lib/trash'
import type { Bookmark } from '@/lib/types'
import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import BookmarkCreateModal from '@/components/parts/Bookmarks/BookmarkCreateModal'
import BookmarkEditModal from '@/components/parts/Bookmarks/BookmarkEditModal'
import BookmarksEmptyState from '@/components/parts/Bookmarks/BookmarksEmptyState'
import BulkActionBar from '@/components/parts/Bookmarks/BulkActionBar'
import CreateCollection from '@/components/parts/Bookmarks/CreateCollection'
import PinnedList from '@/components/parts/Bookmarks/PinnedList'
import SmartSearch from '@/components/parts/Bookmarks/SmartSearch'
import BookmarkList from '@/components/parts/BookmarkList'
import CollectionHeader from '@/components/parts/CollectionHeader'
import CollectionTree from '@/components/parts/CollectionTree'
import PinnedTags from '@/components/parts/Tags/PinnedTags'
import TagManageModal from '@/components/parts/Tags/TagManageModal'
import TrashView from '@/components/parts/TrashView'
import ActionBtn from '@/components/ui/ActionBtn'
import VisuallyHidden from '@/components/ui/VisuallyHidden'

import styles from './styles.module.css'

interface BookmarksViewProps {
  searchQuery: string
  selectedTags: string[]
  onSearchChange: (query: string) => void
  onSelectedTagsChange: (tags: string[]) => void
}

export default function BookmarksView({
  searchQuery,
  selectedTags: requestedTags,
  onSearchChange,
  onSelectedTagsChange
}: BookmarksViewProps) {
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null)
  const [editingBookmark, setEditingBookmark] = useState<Bookmark | null>(null)
  const [isAdding, setIsAdding] = useState(false)
  const [sort, setSort] = useLibrarySort()
  const mainRef = useRef<HTMLDivElement>(null)

  const { manifest } = useManifest()
  const { settings } = useSettings()
  // A tag from an old link, or deleted since: nothing would show that it still
  // filters the list
  const selectedTags = useMemo(
    () =>
      requestedTags.filter(
        (id) => id === 'unsorted' || manifest?.tags?.some((t) => t.id === id)
      ),
    [requestedTags, manifest]
  )
  const visibleBookmarks = useMemo(
    () =>
      filterVisibleBookmarks(manifest?.items ?? [], {
        tags: manifest?.tags ?? [],
        searchQuery,
        selectedTags,
        collectionId: selectedCollectionId,
        showHidden: settings.showHiddenBookmarks
      }),
    [
      manifest,
      searchQuery,
      selectedTags,
      selectedCollectionId,
      settings.showHiddenBookmarks
    ]
  )

  // Rows in the collapsed "Pinned" section cannot be seen either
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const selectableBookmarks = useMemo(
    () =>
      pinnedOpen ? visibleBookmarks : visibleBookmarks.filter((b) => !b.pinned),
    [visibleBookmarks, pinnedOpen]
  )

  const {
    selectedIds,
    handleToggleSelect,
    handleSelectAll,
    handleClearSelection
  } = useBookmarkSelection(selectableBookmarks)

  const tagModal = useTagManageModal()

  const handleTagClick = (tagId: string) => {
    onSelectedTagsChange(
      selectedTags.includes(tagId)
        ? selectedTags.filter((id) => id !== tagId)
        : [...selectedTags, tagId]
    )
  }

  const isFiltering = searchQuery.trim() !== '' || selectedTags.length > 0

  const handleClearSearch = () => {
    onSearchChange('')
    onSelectedTagsChange([])
    // The button that was clicked goes away
    mainRef.current?.focus()
  }

  const handleShowAllCollections = () => {
    setSelectedCollectionId(null)
    mainRef.current?.focus()
  }

  return (
    <>
      {/* Top section - full width */}
      <div className={styles.topSection}>
        <SmartSearch
          searchQuery={searchQuery}
          selectedTags={selectedTags}
          onSearchChange={onSearchChange}
          onSelectedTagsChange={onSelectedTagsChange}
        />
        <PinnedTags
          selectedTags={selectedTags}
          onTagClick={handleTagClick}
          onManageTags={tagModal.openForManagement}
        />
      </div>

      {/* Two column section */}
      <div className={styles.twoColumns}>
        <div className={styles.sidebar}>
          <div className={styles.sidebarActions}>
            <ActionBtn
              icon={BookmarkPlus}
              label='Add bookmark'
              size='lg'
              onClick={() => setIsAdding(true)}
            />
            <CreateCollection />
          </div>
          <CollectionTree
            selectedCollectionId={selectedCollectionId}
            onSelectCollection={setSelectedCollectionId}
            onBookmarksMoved={(ids) => {
              if (ids.some((id) => selectedIds.has(id))) handleClearSelection()
            }}
          />
        </div>
        <div
          ref={mainRef}
          className={styles.main}
          tabIndex={-1}
          data-bookmarks-main=''
        >
          {selectedCollectionId === TRASH_ID ? (
            <TrashView
              searchQuery={searchQuery}
              selectedTags={selectedTags}
              onClearSearch={handleClearSearch}
            />
          ) : (
            <>
              <CollectionHeader
                collectionId={selectedCollectionId}
                onCollectionDeleted={() => setSelectedCollectionId(null)}
              />
              {!!manifest?.items?.length && (
                <BulkActionBar
                  totalCount={selectableBookmarks.length}
                  selectedIds={selectedIds}
                  onSelectAll={handleSelectAll}
                  onClearSelection={handleClearSelection}
                  sort={sort}
                  onSortChange={setSort}
                />
              )}
              <VisuallyHidden role='status'>
                {isFiltering &&
                  `${visibleBookmarks.length} bookmark${visibleBookmarks.length === 1 ? '' : 's'} found`}
              </VisuallyHidden>
              {visibleBookmarks.length === 0 && (
                <BookmarksEmptyState
                  isFiltering={isFiltering}
                  collectionId={selectedCollectionId}
                  onAddBookmark={() => setIsAdding(true)}
                  onClearSearch={handleClearSearch}
                  onShowAllCollections={handleShowAllCollections}
                />
              )}
              <PinnedList
                searchQuery={searchQuery}
                selectedTags={selectedTags}
                selectedCollectionId={selectedCollectionId}
                sort={sort}
                open={pinnedOpen}
                onOpenChange={setPinnedOpen}
                onEdit={setEditingBookmark}
                onAddTags={tagModal.openForBookmark}
                selectedIds={selectedIds}
                onToggleSelect={handleToggleSelect}
              />
              <BookmarkList
                searchQuery={searchQuery}
                selectedTags={selectedTags}
                selectedCollectionId={selectedCollectionId}
                sort={sort}
                onEdit={setEditingBookmark}
                onAddTags={tagModal.openForBookmark}
                selectedIds={selectedIds}
                onToggleSelect={handleToggleSelect}
              />
            </>
          )}
        </div>
      </div>

      <BookmarkCreateModal
        open={isAdding}
        onClose={() => setIsAdding(false)}
        collectionId={
          selectedCollectionId &&
          selectedCollectionId !== 'uncategorized' &&
          selectedCollectionId !== TRASH_ID
            ? selectedCollectionId
            : undefined
        }
      />
      <BookmarkEditModal
        bookmark={editingBookmark}
        onClose={() => setEditingBookmark(null)}
      />
      <TagManageModal
        open={tagModal.isOpen}
        onClose={tagModal.close}
        bookmark={tagModal.bookmarkForTags}
      />
    </>
  )
}
