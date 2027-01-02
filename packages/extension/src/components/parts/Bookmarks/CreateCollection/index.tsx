import { Folder, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { describeFailure } from '@/lib/errors'

import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useCollections } from '@/components/hooks/useCollections'

import ActionBtn from '@/components/ui/ActionBtn'

import styles from './styles.module.css'

export default function CreateCollection() {
  const { createCollection } = useCollections()
  const toast = useToast()
  const [isCreating, setIsCreating] = useState(false)
  const [collectionName, setCollectionName] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const collectionNameRef = useRef(collectionName)
  const isSavingRef = useRef(false)

  // Keep ref in sync with state
  useEffect(() => {
    collectionNameRef.current = collectionName
  }, [collectionName])

  const handleCreateCollection = useCallback(async () => {
    const trimmedName = collectionNameRef.current.trim()
    if (!trimmedName) {
      setIsCreating(false)
      setCollectionName('')
      return
    }

    // Enter and then a click outside must not create it twice
    if (isSavingRef.current) return
    isSavingRef.current = true
    try {
      await createCollection({
        name: trimmedName
      })
      setIsCreating(false)
      setCollectionName('')
    } catch (error) {
      // The field stays open with the name, to try again
      toast.error(describeFailure('Failed to create collection', error))
    } finally {
      isSavingRef.current = false
    }
  }, [createCollection, toast])

  useEffect(() => {
    if (isCreating && inputRef.current) {
      inputRef.current.focus()
    }
  }, [isCreating])

  useEffect(() => {
    if (!isCreating) return

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node
      if (containerRef.current && !containerRef.current.contains(target)) {
        handleCreateCollection()
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isCreating, handleCreateCollection])

  const handleStartCreating = () => {
    setIsCreating(true)
    setCollectionName('')
  }

  const handleCancel = () => {
    setIsCreating(false)
    setCollectionName('')
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleCreateCollection()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      handleCancel()
    }
  }

  if (!isCreating) {
    return (
      <ActionBtn
        icon={Plus}
        label='New collection'
        size='lg'
        onClick={handleStartCreating}
      />
    )
  }

  return (
    <div ref={containerRef} className={styles.component}>
      <div className={styles.createRow}>
        <Folder size={16} className={styles.icon} />
        <input
          ref={inputRef}
          type='text'
          className={styles.input}
          value={collectionName}
          onChange={(e) => setCollectionName(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder='Collection name'
          aria-label='Collection name'
        />
        <ActionBtn
          icon={X}
          size='sm'
          onClick={handleCancel}
          title='Cancel'
          aria-label='Cancel'
        />
      </div>
    </div>
  )
}
