import {
  Bookmark,
  EyeOff,
  FolderOpen,
  SearchX,
  TriangleAlert
} from 'lucide-react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'

import Button from '@/components/ui/Button'
import EmptyState from '@/components/ui/EmptyState'

interface BookmarksEmptyStateProps {
  /** A search or a tag filter is active */
  isFiltering: boolean
  /** Collection id, 'uncategorized', or null for every collection */
  collectionId: string | null
  onAddBookmark: () => void
  onClearSearch: () => void
  onShowAllCollections: () => void
}

/** Why the library shows no bookmark, and what to do about it */
export default function BookmarksEmptyState({
  isFiltering,
  collectionId,
  onAddBookmark,
  onClearSearch,
  onShowAllCollections
}: BookmarksEmptyStateProps) {
  const { manifest } = useManifest()
  const { navigate } = useNavigation()

  if (!manifest) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title='Your bookmarks could not be loaded'
        description='Try again, or sign out and back in.'
      >
        <Button type='button' onClick={() => window.location.reload()}>
          Try again
        </Button>
      </EmptyState>
    )
  }

  const items = manifest.items || []

  if (items.length === 0) {
    return (
      <EmptyState
        icon={Bookmark}
        title='No bookmarks yet'
        description='Import the ones from your browser, or open a page and click the Sanctuar icon in the toolbar to save it.'
      >
        <Button
          type='button'
          onClick={() => navigate('/settings', { settingsTab: 'import' })}
        >
          Import bookmarks
        </Button>
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={onAddBookmark}
        >
          Add a bookmark
        </Button>
      </EmptyState>
    )
  }

  if (isFiltering) {
    return (
      <EmptyState
        icon={SearchX}
        title='No bookmark matches your search'
        description={
          collectionId
            ? 'Only this collection was searched.'
            : 'Try fewer words or tags.'
        }
      >
        <Button type='button' onClick={onClearSearch}>
          Clear search
        </Button>
        {collectionId && (
          <Button
            type='button'
            variant='ghost'
            color='light'
            onClick={onShowAllCollections}
          >
            Search all bookmarks
          </Button>
        )}
      </EmptyState>
    )
  }

  const inCollection = items.filter((item) =>
    collectionId === 'uncategorized'
      ? !item.collectionId
      : !collectionId || item.collectionId === collectionId
  )

  if (inCollection.length > 0) {
    return (
      <EmptyState
        icon={EyeOff}
        title={
          inCollection.length === 1
            ? 'The only bookmark here is hidden'
            : `All ${inCollection.length} bookmarks here are hidden`
        }
        description='Use the "Hidden" button at the top of the page to show them.'
      />
    )
  }

  if (collectionId === 'uncategorized') {
    return (
      <EmptyState icon={FolderOpen} title='Every bookmark is in a collection'>
        <Button type='button' onClick={onShowAllCollections}>
          Show all bookmarks
        </Button>
      </EmptyState>
    )
  }

  return (
    <EmptyState
      icon={FolderOpen}
      title='This collection is empty'
      description='Drag bookmarks onto its name in the list of collections, or select some and choose Move.'
    >
      <Button type='button' onClick={onAddBookmark}>
        Add a bookmark
      </Button>
      <Button
        type='button'
        variant='ghost'
        color='light'
        onClick={onShowAllCollections}
      >
        Show all bookmarks
      </Button>
    </EmptyState>
  )
}
