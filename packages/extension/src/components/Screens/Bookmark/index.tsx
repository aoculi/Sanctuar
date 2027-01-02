import {
  Check,
  ExternalLink,
  Loader2,
  Pencil,
  Trash2,
  Undo2
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useConfirmDuplicate } from '@/components/hooks/useConfirmDuplicate'
import { useCollections } from '@/components/hooks/useCollections'
import usePopupSize from '@/components/hooks/usePopupSize'
import { describeFailure } from '@/lib/errors'
import {
  captureCurrentPage,
  refreshBookmarkMetadata,
  type MetadataResponse
} from '@/lib/pageCapture'
import { requestSiteAccess, SITE_ACCESS_REFUSED } from '@/lib/siteAccess'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem, setStorageItem } from '@/lib/storage'
import { openExtensionPage } from '@/lib/tabs'
import type { Bookmark as BookmarkItem } from '@/lib/types'
import { formatRelativeTime, generateId, normalizeUrl } from '@/lib/utils'
import { isWebUrl, NOT_WEB_ERROR } from '@/lib/validation'

import BookmarkForm, {
  type BookmarkFormData
} from '@/components/parts/Bookmarks/BookmarkForm'
import Header from '@/components/parts/Header'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

/** What the last action did, so the result screen can offer Undo */
type Outcome =
  | { kind: 'created'; bookmark: BookmarkItem }
  | { kind: 'updated'; previous: BookmarkItem }
  | { kind: 'removed'; bookmark: BookmarkItem }

const toFormData = (b: BookmarkItem): Partial<BookmarkFormData> => ({
  url: b.url,
  title: b.title,
  note: b.note,
  description: b.description ?? '',
  picture: b.picture,
  tags: b.tags,
  collectionId: b.collectionId,
  hidden: b.hidden ?? false
})

/** How long the result screen stays before closing itself ("After saving: close") */
const AUTO_CLOSE_MS = 1200

const emptyBookmark = {
  id: '',
  created_at: 0,
  updated_at: 0,
  url: '',
  title: '',
  note: '',
  description: '',
  picture: '',
  tags: [] as string[],
  collectionId: undefined as string | undefined
}

export default function Bookmark() {
  usePopupSize('compact')
  const { selectedBookmark } = useNavigation()
  const toast = useToast()
  const confirmDuplicate = useConfirmDuplicate()
  const { isSaving, isLoading: manifestLoading, reload } = useManifest()
  const { settings, isLoading: settingsLoading } = useSettings()
  const {
    addBookmark,
    updateBookmark,
    deleteBookmark,
    discardBookmark,
    undeleteBookmarks,
    revertBookmark,
    bookmarks
  } = useBookmarks()
  const { collections } = useCollections()

  // The collection used for the last new bookmark, if it still exists
  const getLastCollectionId = async (): Promise<string | undefined> => {
    try {
      const id = await getStorageItem<string>(STORAGE_KEYS.LAST_COLLECTION)
      return id && collections.some((c) => c.id === id) ? id : undefined
    } catch {
      return undefined
    }
  }

  const [initialFormData, setInitialFormData] = useState<
    Partial<BookmarkFormData>
  >({})
  const [isLoading, setIsLoading] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [isWorking, setIsWorking] = useState(false)
  const [existingBookmarkId, setExistingBookmarkId] = useState<string | null>(
    null
  )
  // Editing a bookmark that was just saved, via "Edit" on the result screen
  const [isEditingSaved, setIsEditingSaved] = useState(false)
  const [autoCloseCancelled, setAutoCloseCancelled] = useState(false)
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)
  const hasLoadedRef = useRef(false)
  /** What the form creates gets this id, however often it has to be sent */
  const newIdRef = useRef(generateId())
  /** Normalized address of the page the popup was opened on, once captured */
  const currentPageRef = useRef<string | null>(null)

  // Find the bookmark being edited (by selectedBookmark ID or by URL match)
  let bookmark =
    bookmarks.find(
      (item) => item.id === selectedBookmark || item.id === existingBookmarkId
    ) || null
  if (selectedBookmark === 'blank' && !existingBookmarkId) {
    bookmark = emptyBookmark
  }
  // Initialize form data when editing an existing bookmark (via selectedBookmark)
  useEffect(() => {
    if (selectedBookmark === 'blank') {
      if (hasLoadedRef.current) return
      hasLoadedRef.current = true
      getLastCollectionId().then((collectionId) =>
        setInitialFormData({ url: '', title: '', note: '', description: '', picture: '', tags: [], collectionId, hidden: false })
      )
      return
    }
    if (selectedBookmark && bookmark?.id) {
      setInitialFormData({
        url: bookmark.url,
        title: bookmark.title,
        note: bookmark.note,
        description: bookmark.description ?? '',
        picture: bookmark.picture,
        tags: bookmark.tags,
        collectionId: bookmark.collectionId,
        hidden: bookmark.hidden ?? false
      })
      hasLoadedRef.current = true
    }
  }, [selectedBookmark, bookmark])

  // An attempt without an answer turned out to be saved: the form, left as it is,
  // now edits that bookmark
  useEffect(() => {
    if (isLoading || outcome || existingBookmarkId) return
    const created = bookmarks.find(({ id }) => id === newIdRef.current)
    if (!created) return
    setExistingBookmarkId(created.id)
    setIsEditingSaved(true)
  }, [isLoading, outcome, existingBookmarkId, bookmarks])

  // Capture current page when creating a new bookmark
  useEffect(() => {
    if (
      hasLoadedRef.current ||
      selectedBookmark ||
      manifestLoading ||
      settingsLoading
    ) {
      return
    }
    // Mark as started right away: `bookmarks` changes on every render, and
    // this must never run twice (it may create a bookmark in quick-save mode)
    hasLoadedRef.current = true

    const loadCurrentPage = async () => {
      setIsLoading(true)
      toast.clear()

      const result = await captureCurrentPage()
      if (result.ok) {
        // Check if this page is already saved (ignoring tracking params,
        // www., trailing slash, #fragment, http vs https)
        const normalized = normalizeUrl(result.bookmark.url)
        currentPageRef.current = normalized
        const existing = bookmarks.find(
          (b) => normalizeUrl(b.url) === normalized
        )

        if (existing) {
          // Switch to edit mode with existing bookmark data
          setExistingBookmarkId(existing.id)
          setInitialFormData({
            url: existing.url,
            title: existing.title,
            note: existing.note,
            description: existing.description ?? '',
            picture: existing.picture,
            tags: existing.tags,
            collectionId: existing.collectionId,
            hidden: existing.hidden ?? false
          })
        } else if (!isWebUrl(result.bookmark.url)) {
          toast.error(NOT_WEB_ERROR, { duration: null })
          setInitialFormData({ url: '', title: '', note: '', description: '', picture: '', tags: [], collectionId: undefined, hidden: false })
        } else {
          // New bookmark - use captured page data
          const captured: BookmarkFormData = {
            url: result.bookmark.url,
            title: result.bookmark.title,
            note: result.bookmark.note,
            description: result.bookmark.description ?? '',
            picture: result.bookmark.picture,
            tags: result.bookmark.tags,
            collectionId:
              result.bookmark.collectionId ?? (await getLastCollectionId()),
            hidden: false
          }
          // "Save immediately": create it now, then show the result screen
          // (Undo / Edit / Done). Falls back to the form if saving fails.
          if (settings.popupOpenAction === 'save') {
            await createBookmark(captured)
          }
          setInitialFormData(captured)
        }
      } else {
        // Stays until dismissed: it explains why the form is empty
        toast.error(result.error, { duration: null })
        // Set empty form data so BookmarkForm renders instead of showing a spinner
        setInitialFormData({ url: '', title: '', note: '', description: '', picture: '', tags: [], collectionId: undefined, hidden: false })
      }

      hasLoadedRef.current = true
      setIsLoading(false)
    }

    loadCurrentPage()
  }, [selectedBookmark, toast, bookmarks, manifestLoading, settingsLoading])

  /** From the page itself if it is open here, which needs no permission */
  const readMetadata = async (url: string): Promise<MetadataResponse> => {
    if (normalizeUrl(url) !== currentPageRef.current) {
      // First: the browser only asks right after the click
      return (await requestSiteAccess())
        ? refreshBookmarkMetadata(url)
        : { ok: false, error: SITE_ACCESS_REFUSED }
    }
    const page = await captureCurrentPage()
    if (!page.ok) return page
    const { title, picture, description = '' } = page.bookmark
    return { ok: true, title, favicon: picture, description }
  }

  const handleRefreshMetadata = async () => {
    const url = initialFormData.url?.trim()
    if (!url) return

    const reading = readMetadata(url)
    setIsRefreshing(true)
    toast.clear()

    try {
      const result = await reading
      if (result.ok) {
        setInitialFormData((prev) => ({
          ...prev,
          title: result.title,
          // Keep the current icon when the page declares none
          picture: result.favicon || prev.picture,
          // Keep the current description when the page has none
          ...(result.description ? { description: result.description } : {})
        }))
      } else {
        toast.error(result.error)
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to refresh metadata'
      toast.error(errorMessage)
    } finally {
      setIsRefreshing(false)
    }
  }

  /** Create a bookmark and show the result screen; returns false on failure */
  const createBookmark = async (data: BookmarkFormData): Promise<boolean> => {
    try {
      const created = await addBookmark(
        {
          url: data.url,
          title: data.title,
          note: data.note,
          description: data.description || undefined,
          picture: data.picture,
          tags: data.tags,
          collectionId: data.collectionId,
          hidden: data.hidden,
          pinned: false
        },
        newIdRef.current
      )
      if (!created) {
        await reload()
        toast.error('Your bookmarks could not be loaded. Please try again.')
        return false
      }
      // After "Undo", it would be a new one
      newIdRef.current = generateId()
      // Pre-select this collection next time (also remembers "No collection")
      setStorageItem(
        STORAGE_KEYS.LAST_COLLECTION,
        data.collectionId ?? null
      ).catch(() => {})
      setOutcome({ kind: 'created', bookmark: created })
      return true
    } catch (error) {
      toast.error(describeFailure('Failed to save bookmark', error))
      return false
    }
  }

  const handleSubmit = async (data: BookmarkFormData) => {
    if (!bookmark?.id && !(await confirmDuplicate(data.url))) return
    setIsLoading(true)

    try {
      if (bookmark?.id) {
        const previous = { ...bookmark } as BookmarkItem
        await updateBookmark(bookmark.id, {
          url: data.url,
          title: data.title,
          note: data.note,
          description: data.description || undefined,
          picture: data.picture,
          tags: data.tags,
          collectionId: data.collectionId,
          hidden: data.hidden
        })
        setOutcome({ kind: 'updated', previous })
      } else {
        await createBookmark(data)
      }
    } catch (error) {
      toast.error(describeFailure('Failed to save bookmark', error))
    } finally {
      setIsLoading(false)
    }
  }

  const submitLabel = bookmark?.id ? 'Save' : 'Create'

  const handleRemove = async () => {
    if (!bookmark?.id) return
    const snapshot = { ...bookmark } as BookmarkItem
    setIsWorking(true)
    try {
      await deleteBookmark(snapshot.id)
      setOutcome({ kind: 'removed', bookmark: snapshot })
    } catch (error) {
      toast.error(describeFailure('Failed to remove bookmark', error))
    } finally {
      setIsWorking(false)
    }
  }

  // Undo the last action and go back to the form with the data it had
  const handleUndo = async () => {
    if (!outcome) return
    setIsWorking(true)
    try {
      if (outcome.kind === 'created') {
        await discardBookmark(outcome.bookmark.id)
        setExistingBookmarkId(null)
        setIsEditingSaved(false)
        setInitialFormData(toFormData(outcome.bookmark))
      } else if (outcome.kind === 'updated') {
        await revertBookmark(outcome.previous)
        setInitialFormData(toFormData(outcome.previous))
      } else {
        await undeleteBookmarks([outcome.bookmark])
        if (outcome.bookmark.id !== selectedBookmark) {
          setExistingBookmarkId(outcome.bookmark.id)
        }
        setInitialFormData(toFormData(outcome.bookmark))
      }
      setOutcome(null)
    } catch (error) {
      toast.error(describeFailure('Undo failed', error))
    } finally {
      setIsWorking(false)
    }
  }

  // "Edit" on the result screen: reopen the form on the saved bookmark, so
  // submitting updates it instead of creating a second one
  const handleEditSaved = () => {
    if (!outcome || outcome.kind === 'removed') return
    const target =
      outcome.kind === 'created'
        ? (bookmarks.find((b) => b.id === outcome.bookmark.id) ??
          outcome.bookmark)
        : bookmark
    if (!target?.id) return
    if (target.id !== selectedBookmark) {
      setExistingBookmarkId(target.id)
      setIsEditingSaved(true)
    }
    setInitialFormData(toFormData(target as BookmarkItem))
    setOutcome(null)
  }

  // "After saving: close the popup automatically" — after AUTO_CLOSE_MS,
  // unless the user interacts with the result screen (hover, focus, click, key)
  const autoClose =
    !!outcome &&
    outcome.kind !== 'removed' &&
    settings.afterSave === 'close' &&
    !autoCloseCancelled

  useEffect(() => {
    setAutoCloseCancelled(false)
    pointerStartRef.current = null
  }, [outcome])

  useEffect(() => {
    if (!autoClose) return
    const timer = setTimeout(() => window.close(), AUTO_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [autoClose])

  const cancelAutoClose = () => {
    if (autoClose) setAutoCloseCancelled(true)
  }

  // Layout changes can fire a mousemove under a still cursor, so only a real
  // movement counts as hovering
  const handlePointerMove = (e: React.PointerEvent) => {
    if (!autoClose) return
    const start = pointerStartRef.current
    if (!start) {
      pointerStartRef.current = { x: e.clientX, y: e.clientY }
      return
    }
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) {
      cancelAutoClose()
    }
  }

  const outcomeCollection =
    outcome && outcome.kind !== 'removed'
      ? collections.find(
          (c) =>
            c.id ===
            (outcome.kind === 'created'
              ? outcome.bookmark.collectionId
              : bookmark?.collectionId)
        )
      : undefined

  const outcomeMessage =
    outcome?.kind === 'removed'
      ? 'Bookmark removed'
      : outcome?.kind === 'updated'
        ? 'Bookmark updated'
        : 'Bookmark saved'

  // "Saved 3 weeks ago in Reading" for pages that are already bookmarked
  const existingInfo = (() => {
    if (
      isEditingSaved ||
      !existingBookmarkId ||
      !bookmark?.id ||
      !bookmark.created_at
    )
      return null
    const collection = collections.find((c) => c.id === bookmark.collectionId)
    return `Saved ${formatRelativeTime(bookmark.created_at)}${
      collection ? ` in ${collection.name}` : ''
    }`
  })()

  const handleOpenLibrary = () => {
    openExtensionPage('app')
    window.close()
  }

  return (
    <div className={styles.component}>
      <Header />

      {outcome ? (
        <div
          className={styles.successContainer}
          onPointerDown={cancelAutoClose}
          onPointerMove={handlePointerMove}
          onFocus={cancelAutoClose}
          onKeyDown={cancelAutoClose}
        >
          <div
            className={`${styles.successIcon} ${
              outcome.kind === 'removed' ? styles.removedIcon : ''
            }`}
          >
            {outcome.kind === 'removed' ? (
              <Trash2 size={28} />
            ) : (
              <Check size={32} />
            )}
          </div>
          <span className={styles.successMessage}>{outcomeMessage}</span>
          {outcomeCollection && (
            <span className={styles.successDetail}>
              in {outcomeCollection.name}
            </span>
          )}
          <div className={styles.successActions}>
            <Button
              color='light'
              variant='ghost'
              onClick={handleUndo}
              disabled={isWorking}
            >
              {isWorking ? (
                <Loader2 size={14} className={styles.spinner} />
              ) : (
                <Undo2 size={14} />
              )}
              Undo
            </Button>
            {outcome.kind !== 'removed' && (
              <Button
                color='light'
                variant='ghost'
                onClick={handleEditSaved}
                disabled={isWorking}
              >
                <Pencil size={14} />
                Edit
              </Button>
            )}
            {outcome.kind !== 'removed' && (
              <Button color='light' variant='ghost' onClick={handleOpenLibrary}>
                <ExternalLink size={14} />
                Open my bookmarks
              </Button>
            )}
            {/* No autofocus while auto-closing: focusing would cancel it */}
            <Button
              autoFocus={!autoClose}
              onClick={() => window.close()}
              disabled={isWorking}
            >
              Done
            </Button>
          </div>
          {autoClose && (
            <div className={styles.autoClose} role='status'>
              <div className={styles.autoCloseTrack}>
                <span
                  className={styles.autoCloseBar}
                  style={{ animationDuration: `${AUTO_CLOSE_MS}ms` }}
                />
              </div>
              <span className={styles.autoCloseText}>
                Closing… move the mouse or press a key to keep it open
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className={styles.page}>
          {bookmark?.id && (
            <div className={styles.pageTitle}>
              <Text as='h1' size='1' weight='medium' className={styles.pageTitleText}>
                {existingBookmarkId && !isEditingSaved
                  ? 'Already bookmarked'
                  : 'Edit bookmark'}
              </Text>
              {existingInfo && (
                <span className={styles.pageTitleInfo}>{existingInfo}</span>
              )}
            </div>
          )}

          <BookmarkForm
            initialData={initialFormData}
            onSubmit={handleSubmit}
            isSubmitting={isSaving}
            savedUrl={bookmark?.id ? bookmark.url : undefined}
            submitLabel={submitLabel}
            layout='popup'
            autoFocusNote={!bookmark?.id}
            onRefreshMetadata={
              bookmark?.id && initialFormData.url?.trim()
                ? handleRefreshMetadata
                : undefined
            }
            isRefreshing={isRefreshing || isLoading}
            secondaryAction={
              bookmark?.id ? (
                <Button
                  type='button'
                  variant='ghost'
                  color='light'
                  className={styles.removeButton}
                  onClick={handleRemove}
                  disabled={isWorking || isSaving}
                  title='Remove this bookmark'
                >
                  <Trash2 size={14} />
                  Remove
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
    </div>
  )
}
