import { Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { useTags } from '@/components/hooks/useTags'
import { getTagColor } from '@/lib/bookmarkUtils'
import type { Tag } from '@/lib/types'

import TagItem from '@/components/parts/Tags/TagItem'

import styles from './styles.module.css'

interface SmartSearchProps {
  searchQuery: string
  selectedTags: string[]
  onSearchChange: (query: string) => void
  onSelectedTagsChange: (tags: string[]) => void
}

export default function SmartSearch({
  searchQuery,
  selectedTags,
  onSearchChange,
  onSelectedTagsChange
}: SmartSearchProps) {
  const [isFocused, setIsFocused] = useState(false)
  const [isListOpen, setIsListOpen] = useState(false)
  // -1: none. A suggestion is only highlighted with the arrow keys, so Enter
  // never replaces the typed text unless the user picked a tag.
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const optionId = (index: number) => `${listId}-${index}`
  const { tags } = useTags()

  // Filter tags based on search query
  const filteredTags = useMemo(() => {
    const query = searchQuery.toLowerCase().trim()
    if (query.length === 0) return []

    return tags.filter(
      (tag: Tag) =>
        !selectedTags.includes(tag.id) && tag.name.toLowerCase().includes(query)
    )
  }, [tags, selectedTags, searchQuery])

  // Get selected tag objects
  const selectedTagObjects = useMemo(() => {
    return tags.filter((tag: Tag) => selectedTags.includes(tag.id))
  }, [tags, selectedTags])

  const handleSelectTag = (tagId: string) => {
    if (!selectedTags.includes(tagId)) {
      onSelectedTagsChange([...selectedTags, tagId])
      onSearchChange('')
      setHighlightedIndex(-1)
      setIsListOpen(false)
      inputRef.current?.focus()
    }
  }

  const handleRemoveTag = (tagId: string) => {
    onSelectedTagsChange(selectedTags.filter((id) => id !== tagId))
  }

  const showSuggestions = isListOpen && filteredTags.length > 0

  const closeList = () => {
    setIsListOpen(false)
    setHighlightedIndex(-1)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Enter that only confirms an input method suggestion
    if (e.nativeEvent.isComposing) return

    if (e.key === 'ArrowDown' && filteredTags.length > 0) {
      e.preventDefault()
      setIsListOpen(true)
      setHighlightedIndex((prev) => Math.min(prev + 1, filteredTags.length - 1))
    } else if (e.key === 'ArrowUp' && showSuggestions) {
      e.preventDefault()
      setHighlightedIndex((prev) => Math.max(prev - 1, -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const highlighted = showSuggestions && filteredTags[highlightedIndex]
      if (highlighted) handleSelectTag(highlighted.id)
      // The list already shows the results: only get the tags out of the way
      else closeList()
    } else if (e.key === 'Escape' && showSuggestions) {
      e.preventDefault()
      closeList()
    } else if (
      e.key === 'Backspace' &&
      searchQuery === '' &&
      selectedTags.length > 0
    ) {
      onSelectedTagsChange(selectedTags.slice(0, -1))
    }
  }

  useEffect(() => {
    if (highlightedIndex >= 0) {
      document
        .getElementById(optionId(highlightedIndex))
        ?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [highlightedIndex])

  return (
    <div className={styles.component}>
      <div className={`${styles.searchBox} ${isFocused ? styles.focused : ''}`}>
        <Search className={styles.searchIcon} strokeWidth={1.5} size={18} />

        {selectedTagObjects.length > 0 && (
          <div className={styles.selectedTags}>
            {selectedTagObjects.map((tag: Tag) => (
              <TagItem
                key={tag.id}
                tagId={tag.id}
                tagName={tag.name}
                tags={tags}
                onRemove={() => handleRemoveTag(tag.id)}
              />
            ))}
          </div>
        )}

        <input
          ref={inputRef}
          type='text'
          className={styles.input}
          role='combobox'
          aria-label='Search bookmarks or tags'
          aria-autocomplete='list'
          aria-expanded={showSuggestions}
          aria-controls={showSuggestions ? listId : undefined}
          aria-activedescendant={
            showSuggestions && highlightedIndex >= 0
              ? optionId(highlightedIndex)
              : undefined
          }
          autoComplete='off'
          placeholder={
            selectedTags.length > 0
              ? 'Add more...'
              : 'Search bookmarks or tags...'
          }
          value={searchQuery}
          onChange={(e) => {
            onSearchChange(e.target.value)
            setHighlightedIndex(-1)
            setIsListOpen(true)
          }}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            setIsFocused(false)
            closeList()
          }}
          onKeyDown={handleKeyDown}
        />
      </div>

      {showSuggestions && (
        <div className={styles.suggestions}>
          <div className={styles.suggestionsHeader}>Filter by tag</div>
          <div
            id={listId}
            className={styles.suggestionsList}
            role='listbox'
            aria-label='Filter by tag'
          >
            {filteredTags.map((tag: Tag, index: number) => {
              const colorInfo = getTagColor(tag.id, tags)
              return (
                <div
                  key={tag.id}
                  id={optionId(index)}
                  role='option'
                  aria-selected={index === highlightedIndex}
                  className={`${styles.suggestionItem} ${
                    index === highlightedIndex ? styles.highlighted : ''
                  }`}
                  // Keep the focus in the field
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelectTag(tag.id)}
                >
                  <span
                    className={styles.suggestionDot}
                    style={{
                      backgroundColor: colorInfo?.tagColor ?? 'var(--primary)'
                    }}
                  />
                  <span>{tag.name}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
