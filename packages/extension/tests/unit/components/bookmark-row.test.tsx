import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'
import type { Bookmark } from '@/lib/types'

function renderRow(picture: string) {
  const bookmark: Bookmark = {
    id: 'b1',
    url: 'https://private.example/page',
    title: 'Private',
    note: '',
    picture,
    tags: [],
    created_at: 0,
    updated_at: 0
  }
  return render(<BookmarkRow bookmark={bookmark} tags={[]} />).container
}

describe('BookmarkRow icon', () => {
  it.each(['', '  '])(
    'contacts no site when the bookmark has no stored icon',
    (picture) => {
      const row = renderRow(picture)
      expect(row.querySelector('img')).toBeNull()
      expect(row.querySelector('svg.lucide-globe')).not.toBeNull()
    }
  )

  it('shows the stored icon', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    expect(renderRow(icon).querySelector('img')).toHaveAttribute('src', icon)
  })
})
