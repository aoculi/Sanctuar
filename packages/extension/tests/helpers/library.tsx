import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'

import BookmarksView from '@/components/parts/BookmarksView'
import type { Settings } from '@/lib/storage'

import { TestProviders } from './manifest-provider'

interface LibraryProps {
  search?: string
  tags?: string[]
  settings?: Partial<Settings>
}

/** The list of the library, on the vault of manifest-provider.tsx */
function Library({ search = '', tags = [], settings }: LibraryProps) {
  const [searchQuery, setSearchQuery] = useState(search)
  const [selectedTags, setSelectedTags] = useState(tags)
  return (
    <TestProviders settings={settings}>
      <BookmarksView
        searchQuery={searchQuery}
        selectedTags={selectedTags}
        onSearchChange={setSearchQuery}
        onSelectedTagsChange={setSelectedTags}
      />
    </TestProviders>
  )
}

/** Opens it, and waits for what it reads from the storage */
export async function renderLibrary(props: LibraryProps = {}) {
  const page = render(<Library {...props} />)
  await act(async () => {})
  return page
}

export const button = (name: string | RegExp) =>
  screen.getByRole('button', { name })
export const checkbox = (name: string) => screen.getByRole('checkbox', { name })
export const searchBox = () => screen.getByRole('combobox', { name: /search/i })

export async function deleteBookmark(title: string) {
  await userEvent.click(button(`Delete ${title}`))
  await userEvent.click(button('Delete bookmark'))
}

/** Enough of DataTransfer to carry data from dragstart to drop */
export function dataTransfer() {
  const data = new Map<string, string>()
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    get types() {
      return [...data.keys()]
    }
  }
}
