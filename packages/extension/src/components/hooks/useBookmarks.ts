import { useCallback } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { applyManualOrder } from '@/lib/bookmarkUtils'
import type { Bookmark } from '@/lib/types'
import { generateId } from '@/lib/utils'
import { validateBookmarkInput } from '@/lib/validation'

export function useBookmarks() {
  const { manifest, save } = useManifest()

  const addBookmark = useCallback(
    async (bookmark: Omit<Bookmark, 'id' | 'created_at' | 'updated_at'>) => {
      if (!manifest) return

      // Validate input
      const validationError = validateBookmarkInput({
        url: bookmark.url,
        title: bookmark.title,
        note: bookmark.note,
        picture: bookmark.picture,
        tags: bookmark.tags
      })
      if (validationError) {
        throw new Error(validationError)
      }

      const now = Date.now()
      const newBookmark: Bookmark = {
        ...bookmark,
        id: generateId(),
        created_at: now,
        updated_at: now
      }

      await save({
        ...manifest,
        items: [...(manifest.items || []), newBookmark]
      })
      return newBookmark
    },
    [manifest, save]
  )

  /**
   * Put a bookmark back as it was before it was deleted or edited. Used by
   * "Undo", so it is not validated: what was in the vault may always return.
   */
  const restoreBookmark = useCallback(
    async (bookmark: Bookmark) => {
      if (!manifest) return
      const items = manifest.items || []
      const exists = items.some((item: Bookmark) => item.id === bookmark.id)
      await save({
        ...manifest,
        items: exists
          ? items.map((item: Bookmark) =>
              item.id === bookmark.id
                ? { ...bookmark, updated_at: Date.now() }
                : item
            )
          : [...items, bookmark]
      })
    },
    [manifest, save]
  )

  /**
   * Batch add multiple bookmarks in a single save operation to avoid version conflicts
   */
  const addBookmarks = useCallback(
    async (
      bookmarks: Array<Omit<Bookmark, 'id' | 'created_at' | 'updated_at'>>
    ) => {
      if (!manifest) {
        throw new Error('Cannot add bookmarks: manifest not loaded')
      }

      const now = Date.now()
      const newBookmarks: Bookmark[] = []

      // Validate all bookmarks first
      for (const bookmark of bookmarks) {
        const validationError = validateBookmarkInput({
          url: bookmark.url,
          title: bookmark.title,
          note: bookmark.note,
          picture: bookmark.picture,
          tags: bookmark.tags
        })
        if (validationError) {
          throw new Error(
            `Validation error for "${bookmark.title}": ${validationError}`
          )
        }

        newBookmarks.push({
          ...bookmark,
          id: generateId(),
          created_at: now,
          updated_at: now
        })
      }

      // Add all bookmarks in a single save operation
      await save({
        ...manifest,
        items: [...(manifest.items || []), ...newBookmarks]
      })
    },
    [manifest, save]
  )

  const updateBookmark = useCallback(
    async (
      id: string,
      updates: Partial<Omit<Bookmark, 'id' | 'created_at'>>
    ) => {
      if (!manifest) return

      // Validate input if URL or title is being updated
      if (updates.url !== undefined || updates.title !== undefined) {
        const existingBookmark = manifest.items?.find(
          (item: Bookmark) => item.id === id
        )
        if (existingBookmark) {
          const validationData = {
            url: updates.url ?? existingBookmark.url,
            title: updates.title ?? existingBookmark.title,
            note: updates.note ?? existingBookmark.note,
            picture: updates.picture ?? existingBookmark.picture,
            tags: updates.tags ?? existingBookmark.tags
          }
          const validationError = validateBookmarkInput(
            validationData,
            existingBookmark.url
          )
          if (validationError) {
            throw new Error(validationError)
          }
        }
      }

      await save({
        ...manifest,
        items: (manifest.items || []).map((item: Bookmark) =>
          item.id === id
            ? { ...item, ...updates, updated_at: Date.now() }
            : item
        )
      })
    },
    [manifest, save]
  )

  const deleteBookmark = useCallback(
    async (id: string) => {
      if (!manifest) return

      await save({
        ...manifest,
        items: (manifest.items || []).filter((item: Bookmark) => item.id !== id)
      })
    },
    [manifest, save]
  )

  const deleteBookmarks = useCallback(
    async (ids: string[]) => {
      if (!manifest) return

      const idSet = new Set(ids)
      await save({
        ...manifest,
        items: (manifest.items || []).filter((item: Bookmark) => !idSet.has(item.id))
      })
    },
    [manifest, save]
  )

  const updateBookmarks = useCallback(
    async (
      ids: string[],
      updates: Partial<Omit<Bookmark, 'id' | 'created_at'>>
    ) => {
      if (!manifest) return

      await save({
        ...manifest,
        items: (manifest.items || []).map((item: Bookmark) =>
          ids.includes(item.id)
            ? { ...item, ...updates, updated_at: Date.now() }
            : item
        )
      })
    },
    [manifest, save]
  )

  /**
   * Add a tag to several bookmarks, or remove it from them, in a single save.
   * Bookmarks that are already right are left untouched.
   */
  const setTagOnBookmarks = useCallback(
    async (ids: string[], tagId: string, tagged: boolean) => {
      if (!manifest) return

      const idSet = new Set(ids)
      const needsChange = (item: Bookmark) =>
        idSet.has(item.id) && item.tags.includes(tagId) !== tagged
      const items = manifest.items || []
      if (!items.some(needsChange)) return

      const now = Date.now()
      await save({
        ...manifest,
        items: items.map((item: Bookmark) =>
          needsChange(item)
            ? {
                ...item,
                tags: tagged
                  ? [...item.tags, tagId]
                  : item.tags.filter((id) => id !== tagId),
                updated_at: now
              }
            : item
        )
      })
    },
    [manifest, save]
  )

  const getBookmark = useCallback(
    (id: string): Bookmark | undefined => {
      return manifest?.items?.find((item: Bookmark) => item.id === id)
    },
    [manifest]
  )

  /**
   * Save a new manual order for the bookmarks of the (possibly filtered) list.
   * Does not set updated_at: moving a bookmark is not an edit, and the sync
   * merge compares `order` on its own.
   */
  const reorderBookmarks = useCallback(
    async (orderedIds: string[]) => {
      if (!manifest) return

      await save({
        ...manifest,
        items: applyManualOrder(manifest.items || [], orderedIds)
      })
    },
    [manifest, save]
  )

  return {
    bookmarks: [...(manifest?.items || [])],
    addBookmark,
    addBookmarks,
    updateBookmark,
    updateBookmarks,
    setTagOnBookmarks,
    deleteBookmark,
    deleteBookmarks,
    restoreBookmark,
    getBookmark,
    reorderBookmarks
  }
}
