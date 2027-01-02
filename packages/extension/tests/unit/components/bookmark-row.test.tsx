import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import BookmarkRow from '@/components/parts/Bookmarks/BookmarkRow'
import type { Bookmark } from '@/lib/types'

function renderRow(picture: string, url = 'https://private.example/page') {
  const bookmark: Bookmark = {
    id: 'b1',
    url,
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

describe('BookmarkRow address', () => {
  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/hosts',
    'about:config',
    'nonsense'
  ])('has no link for %j, but still shows the bookmark', (url) => {
    const row = renderRow('', url)
    expect(row.querySelector('a')).toBeNull()
    expect(row).toHaveTextContent('Private')
    expect(row).toHaveTextContent(/can't be opened from here/i)
  })

  it('has a link for a page', () => {
    const url = 'https://private.example/page'
    expect(renderRow('', url).querySelector('a')).toHaveAttribute('href', url)
  })
})
