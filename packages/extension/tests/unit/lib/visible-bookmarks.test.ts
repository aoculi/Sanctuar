import { describe, expect, it } from 'vitest'

import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import { bookmark, tag } from '../../helpers/manifest'

const tags = [tag('work'), tag('read'), tag('fun')]
const items = [
  bookmark('a', { tags: ['work'] }),
  bookmark('b', { tags: ['work', 'read'] }),
  bookmark('c', { tags: ['read'] }),
  bookmark('d')
]
const shown = (selectedTags: string[], searchQuery = '') =>
  filterVisibleBookmarks(items, {
    tags,
    searchQuery,
    selectedTags,
    collectionId: null,
    showHidden: false
  }).map((b) => b.id)

describe('filterVisibleBookmarks: tags', () => {
  it('each extra tag narrows the results', () => {
    expect(shown([])).toEqual(['a', 'b', 'c', 'd'])
    expect(shown(['work'])).toEqual(['a', 'b'])
    expect(shown(['work', 'read'])).toEqual(['b'])
    expect(shown(['work', 'read', 'fun'])).toEqual([])
  })

  it('combines tags with the text search', () => {
    expect(shown(['read'], 'https://c')).toEqual(['c'])
  })

  it("'unsorted' shows the bookmarks without tags", () => {
    expect(shown(['unsorted'])).toEqual(['d'])
  })
})
