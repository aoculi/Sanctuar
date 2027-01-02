import { useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'

import {
  createCollectionsFromTree,
  getFolderKey,
  prepareBookmarksForImport,
  processBookmarkImport
} from '@/lib/bookmarkImport'
import { describeFailure } from '@/lib/errors'
import type { Bookmark, Collection } from '@/lib/types'
import { generateId } from '@/lib/utils'
import { validateBookmarkInput } from '@/lib/validation'

export interface UseBookmarkImportOptions {
  preserveFolderStructure: boolean
  importDuplicates: boolean
}

export interface UseBookmarkImportReturn {
  importFile: File | null
  setImportFile: (file: File | null) => void
  isImporting: boolean
  handleImport: () => Promise<void>
}

export function useBookmarkImport(
  options: UseBookmarkImportOptions
): UseBookmarkImportReturn {
  const { preserveFolderStructure, importDuplicates } = options

  const toast = useToast()
  const { manifest, reload: reloadManifest, save } = useManifest()

  const [importFile, setImportFile] = useState<File | null>(null)
  const [isImporting, setIsImporting] = useState(false)

  const handleImport = async () => {
    if (!importFile) {
      toast.error('Please select a bookmark file')
      return
    }

    // Check if manifest is loaded before proceeding
    if (!manifest) {
      toast.error('Cannot import: manifest not loaded. Please try again.')
      return
    }

    setIsImporting(true)
    toast.clear()

    try {
      // Step 1: Process the bookmark file
      const processResult = await processBookmarkImport({ file: importFile })

      if (processResult.errors.length > 0) {
        console.warn('Import warnings:', processResult.errors)
      }

      // Left out on purpose, and never a reason to refuse the whole file
      const { bookmarkletCount, notWebCount } = processResult
      const skipped = [
        bookmarkletCount > 0 &&
          `${bookmarkletCount} bookmarklet${bookmarkletCount === 1 ? '' : 's'} (javascript: links), which Sanctuar can't run`,
        notWebCount > 0 &&
          `${notWebCount} link${notWebCount === 1 ? '' : 's'} to something that is not a web page, such as file: or about:`
      ].filter(Boolean)
      const skippedNote =
        skipped.length > 0 ? `. Skipped ${skipped.join(', and ')}` : ''

      if (processResult.bookmarksWithPaths.length === 0) {
        toast.error('No valid bookmarks found in the file' + skippedNote)
        setIsImporting(false)
        return
      }

      // Step 2: Create collections and map paths to IDs
      const existingCollections = manifest.collections || []
      let newCollections: Collection[] = []
      let pathToCollectionId = new Map<string, string>()

      if (preserveFolderStructure) {
        const result = createCollectionsFromTree(
          processResult.folderTree,
          existingCollections
        )
        newCollections = result.collections
        pathToCollectionId = result.pathToIdMap
      }

      // Step 3: Prepare bookmarks
      const prepareResult = prepareBookmarksForImport({
        bookmarksWithPaths: processResult.bookmarksWithPaths,
        tagByFolder: preserveFolderStructure && !processResult.isSanctuarFile,
        pinnedTags: processResult.pinnedTags,
        importDuplicates,
        tags: manifest.tags || [],
        existingBookmarks: manifest.items || []
      })

      if (prepareResult.bookmarksToImport.length === 0) {
        const message =
          prepareResult.duplicatesCount > 0
            ? `All ${prepareResult.totalBookmarks} bookmark${prepareResult.totalBookmarks !== 1 ? 's' : ''} are duplicates and were skipped`
            : 'No bookmarks to import'
        toast.info(message + skippedNote)
        setImportFile(null)
        setIsImporting(false)
        return
      }

      // Step 4: Create bookmarks with collection IDs
      const newBookmarks: Bookmark[] = []
      let invalidCount = 0
      for (const imported of prepareResult.bookmarksToImport) {
        const { bookmark, folderPath } = imported
        const validationError = validateBookmarkInput(
          {
            url: bookmark.url,
            title: bookmark.title,
            note: bookmark.note,
            picture: bookmark.picture,
            // Too many tags is no reason to lose the bookmark
            tags: []
          },
          // Its address was already checked, by the rules of the file it is in
          bookmark.url
        )
        if (validationError) {
          invalidCount++
          continue
        }

        const collectionId = preserveFolderStructure
          ? pathToCollectionId.get(getFolderKey(folderPath))
          : undefined

        newBookmarks.push({
          ...bookmark,
          id: generateId(),
          collectionId,
          created_at: imported.createdAt,
          updated_at: imported.updatedAt
        })
      }

      // Step 5: Save everything
      const updatedManifest = {
        ...manifest,
        items: [...(manifest.items || []), ...newBookmarks],
        tags: [...(manifest.tags || []), ...prepareResult.newTags],
        collections: [...existingCollections, ...newCollections]
      }

      await save(updatedManifest)
      await reloadManifest()

      // Step 6: Success message
      let successMessage = `Successfully imported ${newBookmarks.length} bookmark${newBookmarks.length !== 1 ? 's' : ''}`
      if (prepareResult.duplicatesCount > 0) {
        successMessage += ` (${prepareResult.duplicatesCount} duplicate${prepareResult.duplicatesCount !== 1 ? 's' : ''} skipped)`
      }
      if (newCollections.length > 0) {
        successMessage += `, ${newCollections.length} collection${newCollections.length !== 1 ? 's' : ''}`
      }
      const newTagCount = prepareResult.newTags.length
      if (newTagCount > 0) {
        successMessage += `, ${newTagCount} tag${newTagCount !== 1 ? 's' : ''}`
      }
      if (invalidCount > 0) {
        successMessage += `. ${invalidCount} invalid bookmark${invalidCount === 1 ? '' : 's'} left out`
      }
      toast.success(successMessage + skippedNote, {
        // Enough to read what was left out
        duration: skippedNote || invalidCount > 0 ? 15000 : undefined
      })
      setImportFile(null)
    } catch (error) {
      const errorMessage = describeFailure('Import failed', error)
      toast.error(errorMessage)
    } finally {
      setIsImporting(false)
    }
  }

  return {
    importFile,
    setImportFile,
    isImporting,
    handleImport
  }
}
