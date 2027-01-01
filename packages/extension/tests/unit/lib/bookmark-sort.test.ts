import { describe, expect, it } from 'vitest'

import { isBookmarkSort, sortBookmarks } from '@/lib/bookmarkSort'

import { bookmark } from '../../helpers/manifest'

const items = [
  bookmark('a', { title: 'Zebra', order: 1, created_at: 30, updated_at: 30 }),
  bookmark('b', { title: 'élan', created_at: 10, updated_at: 90 }),
  bookmark('c', { title: 'Item 10', order: 0, created_at: 20, updated_at: 20 }),
  bookmark('d', { title: 'item 9', created_at: 40, updated_at: 40 })
]
const ids = (sort: Parameters<typeof sortBookmarks>[1]) =>
  sortBookmarks(items, sort).map((b) => b.id)

describe('sortBookmarks', () => {
  it('manual: by order, then the rows never placed by hand, latest first', () => {
    expect(ids('manual')).toEqual(['c', 'a', 'b', 'd'])
  })

  it('newest and oldest use the date it was saved, not edited', () => {
    expect(ids('newest')).toEqual(['d', 'a', 'c', 'b'])
    expect(ids('oldest')).toEqual(['b', 'c', 'a', 'd'])
  })

  it('title ignores case and accents, and counts numbers', () => {
    expect(ids('title')).toEqual(['b', 'd', 'c', 'a'])
  })

  it('leaves the bookmarks and their manual order alone', () => {
    const before = structuredClone(items)
    sortBookmarks(items, 'title')
    expect(items).toEqual(before)
  })

  it('falls back to the manual order for equal rows', () => {
    const same = [
      bookmark('x', { title: 'Same', order: 2 }),
      bookmark('y', { title: 'Same', order: 1 })
    ]
    expect(sortBookmarks(same, 'title').map((b) => b.id)).toEqual(['y', 'x'])
  })
})

it('isBookmarkSort refuses anything else from storage', () => {
  expect(isBookmarkSort('title')).toBe(true)
  expect(isBookmarkSort('updated')).toBe(false)
  expect(isBookmarkSort(null)).toBe(false)
})
