import { describe, expect, it } from 'vitest'

import { filterVisibleBookmarks } from '@/lib/visibleBookmarks'

import { bookmark } from '../../helpers/manifest'

describe('filterVisibleBookmarks', () => {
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
    ['hidden shown', { showHidden: true }, ['tagged', 'pinned', 'loose', 'hidden']],
    ['a tag', { selectedTags: ['t'] }, ['tagged']],
    ['unsorted', { selectedTags: ['unsorted'] }, ['pinned', 'loose']],
    ['a collection', { collectionId: 'c' }, ['tagged', 'pinned']],
    ['uncategorized', { collectionId: 'uncategorized' }, ['loose']]
  ])('%s', (_, options, expected) => {
    expect(show(options)).toEqual(expected)
  })
})
