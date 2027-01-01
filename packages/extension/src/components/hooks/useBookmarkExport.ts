import { useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { useCollections } from '@/components/hooks/useCollections'
import { createBookmarkFile } from '@/lib/bookmarkExport'

export function useBookmarkExport() {
  const toast = useToast()
  const { bookmarks } = useBookmarks()
  const { collections } = useCollections()
  const { manifest } = useManifest()

  const [isExporting, setIsExporting] = useState(false)
  const [exportWithCollections, setExportWithCollections] = useState(true)

  const handleExport = async () => {
    if (bookmarks.length === 0) {
      toast.info('No bookmarks to export')
      return
    }

    setIsExporting(true)
    toast.clear()

    try {
      const htmlContent = createBookmarkFile({
        bookmarks,
        collections: exportWithCollections ? collections : [],
        tags: manifest?.tags ?? []
      })

      // Create and download the file
      const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `sanctuar-bookmarks-${new Date().toISOString().split('T')[0]}.html`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      toast.success('Bookmarks exported successfully')
    } catch (error) {
      console.error('Error exporting bookmarks:', error)
      toast.error('Failed to export bookmarks')
    } finally {
      setIsExporting(false)
    }
  }

  return {
    isExporting,
    exportWithCollections,
    setExportWithCollections,
    hasCollections: collections.length > 0,
    handleExport
  }
}
