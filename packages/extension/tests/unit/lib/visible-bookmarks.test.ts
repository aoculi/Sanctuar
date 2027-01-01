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

describe('filterVisibleBookmarks: each filter', () => {
  const bookmarks = [
    bookmark('tagged', { tags: ['t'], collectionId: 'c' }),
    bookmark('pinned', { pinned: true, collectionId: 'c' }),
    bookmark('loose'),
    bookmark('hidden', { hidden: true })
  ]
  const show = (options: object) =>
    filterVisibleBookmarks(bookmarks, {
      tags: [],
      searchQuery: '',
      selectedTags: [],
      collectionId: null,
      showHidden: false,
      ...options
    }).map((b) => b.id)

  it.each([
    ['no filter', {}, ['tagged', 'pinned', 'loose']],
    [
      'hidden shown',
      { showHidden: true },
      ['tagged', 'pinned', 'loose', 'hidden']
    ],
    ['a tag', { selectedTags: ['t'] }, ['tagged']],
    ['unsorted', { selectedTags: ['unsorted'] }, ['pinned', 'loose']],
    ['a collection', { collectionId: 'c' }, ['tagged', 'pinned']],
    ['uncategorized', { collectionId: 'uncategorized' }, ['loose']]
  ])('%s', (_, options, expected) => {
    expect(show(options)).toEqual(expected)
  })
})
