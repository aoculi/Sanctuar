import { describe, expect, it } from 'vitest'

import {
  planCollectionDelete,
  undoCollectionDelete
} from '@/lib/collectionDelete'
import { flattenCollectionsWithDepth } from '@/lib/collectionUtils'
import { threeWayMerge } from '@/lib/conflictResolution'
import { moveToTrash } from '@/lib/trash'
import type { Bookmark, Collection, ManifestV1 } from '@/lib/types'

import { bookmark, collection, manifest, T0 } from '../../helpers/manifest'

/**
 * top: first, outer, last
 * outer: before, gone, after
 * gone: inner1, inner2
 */
const START = manifest({
  collections: [
    collection('first', { order: 0 }),
    collection('outer', { order: 1 }),
    collection('last', { order: 2 }),
    collection('before', { parentId: 'outer', order: 0 }),
    collection('gone', { parentId: 'outer', order: 1 }),
    collection('after', { parentId: 'outer', order: 2 }),
    collection('inner1', { parentId: 'gone', order: 0 }),
    collection('inner2', { parentId: 'gone', order: 1 })
  ],
  items: [
    bookmark('a', { collectionId: 'gone' }),
    bookmark('b', { collectionId: 'gone', order: 5, pinned: true }),
    bookmark('deep', { collectionId: 'inner1' }),
    bookmark('other', { collectionId: 'first' })
  ],
  trash: [{ ...bookmark('old', { collectionId: 'gone' }), deleted_at: T0 }]
})
const NOW = T0 + 100

const remove = (from: ManifestV1, id: string, trashIds: string[] = []) =>
  planCollectionDelete(from, id, new Set(trashIds), NOW)
const edit = (
  from: ManifestV1,
  items: Record<string, Partial<Bookmark>>,
  collections: Record<string, Partial<Collection>> = {}
): ManifestV1 => ({
  ...from,
  items: from.items.map((i) =>
    items[i.id] ? { ...i, updated_at: T0 + 50, ...items[i.id] } : i
  ),
  collections: from.collections!.map((c) =>
    collections[c.id] ? { ...c, updated_at: T0 + 50, ...collections[c.id] } : c
  )
})
const merge = (base: ManifestV1, local: ManifestV1, remote: ManifestV1) =>
  threeWayMerge({ base, local, remote }).merged
/** As this device and the other one would merge it */
const bothWays = (base: ManifestV1, one: ManifestV1, other: ManifestV1) => [
  merge(base, one, other),
  merge(base, other, one)
]

const tree = (m: ManifestV1) =>
  flattenCollectionsWithDepth(m.collections!).map(
    ({ collection, depth }) => '-'.repeat(depth) + collection.id
  )
const places = (m: ManifestV1) =>
  Object.fromEntries(
    [...m.items]
      .sort((x, y) => x.id.localeCompare(y.id))
      .map((i) => [i.id, i.collectionId ?? null])
  )
const trashed = (m: ManifestV1) => (m.trash ?? []).map((t) => t.id).sort()
const byId = (m: ManifestV1) => ({
  ...m,
  items: [...m.items].sort((x, y) => x.id.localeCompare(y.id)),
  trash: [...(m.trash ?? [])].sort((x, y) => x.id.localeCompare(y.id)),
  collections: [...m.collections!].sort((x, y) => x.id.localeCompare(y.id))
})

const MOVED_UP = [
  'first',
  'outer',
  '-before',
  '-inner1',
  '-inner2',
  '-after',
  'last'
]

describe('deleting a collection', () => {
  it('keeps its bookmarks, and puts what was inside in its place', () => {
    const { manifest: next, trashedCount } = remove(START, 'gone')
    expect(tree(next)).toEqual(MOVED_UP)
    expect(places(next)).toEqual({
      a: null,
      b: null,
      deep: 'inner1',
      other: 'first'
    })
    expect(trashedCount).toBe(0)
    expect(trashed(next)).toEqual(['old'])
    expect(next.items.every((i) => i.updated_at === T0)).toBe(true)
    expect(next.collections!.every((c) => c.updated_at === T0)).toBe(true)
  })

  it('moves only the chosen bookmarks to the trash', () => {
    const { manifest: next, trashedCount } = remove(START, 'gone', [
      'a',
      'other'
    ])
    expect(trashedCount).toBe(1)
    expect(trashed(next)).toEqual(['a', 'old'])
    expect(places(next)).toEqual({ b: null, deep: 'inner1', other: 'first' })
  })

  it('works at the top level, and does not change what it is given', () => {
    const copy = structuredClone(START)
    const { manifest: next } = remove(START, 'outer')
    expect(tree(next)).toEqual([
      'first',
      'before',
      'gone',
      '-inner1',
      '-inner2',
      'after',
      'last'
    ])
    expect(START).toEqual(copy)
  })
})

describe('while another device changes something', () => {
  it.each([[[]], [['a', 'b']]])(
    'a bookmark or collection moved there stays moved (trashed: %s)',
    (trashIds) => {
      const mine = remove(START, 'gone', trashIds).manifest
      const theirs = edit(
        START,
        { a: { collectionId: 'last' } },
        { inner1: { parentId: 'first' } }
      )
      for (const merged of bothWays(START, mine, theirs)) {
        expect(places(merged).a).toBe('last')
        expect(places(merged).b).toBe(trashIds.length ? undefined : null)
        expect(tree(merged)).toEqual([
          'first',
          '-inner1',
          'outer',
          '-before',
          '-inner2',
          '-after',
          'last'
        ])
      }
    }
  )

  it('the collection comes back, with what was inside, if something was added to it', () => {
    const mine = remove(START, 'gone', ['a', 'b']).manifest
    const theirs = {
      ...START,
      items: [...START.items, bookmark('new', { collectionId: 'gone' })]
    }
    for (const merged of bothWays(START, mine, theirs)) {
      expect(tree(merged)).toEqual(tree(START))
      expect(places(merged).new).toBe('gone')
      expect(trashed(merged)).toEqual(['a', 'b', 'old'])
    }
  })

  it('a bookmark edited there is not trashed', () => {
    const mine = remove(START, 'gone', ['a', 'b']).manifest
    const theirs = edit(START, { a: { title: 'Edited' } })
    for (const merged of bothWays(START, mine, theirs)) {
      expect(places(merged).a).toBeNull()
      expect(merged.items.find((i) => i.id === 'a')!.title).toBe('Edited')
      expect(trashed(merged)).toEqual(['b', 'old'])
    }
  })

  it('both collections go if each device deletes one of them', () => {
    const inner = remove(START, 'gone').manifest
    const outer = remove(START, 'outer').manifest
    for (const merged of bothWays(START, inner, outer)) {
      expect(tree(merged).map((name) => name.replace(/-/g, ''))).toEqual(
        expect.arrayContaining(['inner1', 'inner2', 'before', 'after'])
      )
      expect(tree(merged).some((name) => name.startsWith('-'))).toBe(false)
      expect(merged.collections!.map((c) => c.id)).not.toContain('gone')
      expect(merged.collections!.map((c) => c.id)).not.toContain('outer')
      expect(merged.items).toHaveLength(4)
    }
  })

  it('what was added inside goes up to the closest one left', () => {
    const mine = remove(START, 'inner1').manifest
    // Their version never knew that `gone` was about to lose inner1
    const theirs = remove(START, 'gone').manifest
    for (const merged of bothWays(START, mine, theirs)) {
      expect(merged.collections!.find((c) => c.id === 'inner2')!.parentId).toBe(
        'outer'
      )
    }
  })
})

describe('undoing it', () => {
  it.each([[[]], [['a']], [['a', 'b']]])(
    'brings everything back (trashed: %s)',
    (trashIds) => {
      const deleted = remove(START, 'gone', trashIds)
      expect(byId(undoCollectionDelete(deleted.manifest, deleted))).toEqual(
        byId(START)
      )
    }
  )

  it.each([[[]], [['a', 'b']]])(
    'leaves alone what was changed since (trashed: %s)',
    (trashIds) => {
      const deleted = remove(START, 'gone', trashIds)
      const since = edit(
        {
          ...deleted.manifest,
          tags: [{ id: 't', name: 't' }],
          items: [
            ...deleted.manifest.items,
            bookmark('new', { tags: ['t'], collectionId: 'inner2' })
          ]
        },
        { deep: { title: 'Edited' }, a: { collectionId: 'last' } },
        { inner1: { parentId: 'last' }, first: { name: 'Renamed' } }
      )
      const undone = undoCollectionDelete(since, deleted)
      expect(places(undone)).toMatchObject({
        a: trashIds.length > 0 ? 'gone' : 'last',
        b: 'gone',
        deep: 'inner1',
        new: 'inner2'
      })
      expect(undone.tags).toEqual(since.tags)
      expect(tree(undone)).toEqual([
        'first',
        'outer',
        '-before',
        '-gone',
        '--inner2',
        '-after',
        'last',
        '-inner1'
      ])
      const names = undone.collections!.map((c) => c.name)
      expect(names).toContain('Renamed')
      expect(undone.items.find((i) => i.id === 'deep')!.title).toBe('Edited')
    }
  )

  it('does not bring back what was deleted since', () => {
    const deleted = remove(START, 'gone')
    const since = remove(
      moveToTrash(deleted.manifest, ['a'], NOW + 1),
      'inner2'
    ).manifest
    const undone = undoCollectionDelete(since, deleted)
    expect(trashed(undone)).toEqual(['a', 'old'])
    expect(places(undone)).toEqual({
      b: 'gone',
      deep: 'inner1',
      other: 'first'
    })
    expect(tree(undone)).toContain('--inner1')
    expect(undone.collections!.map((c) => c.id)).not.toContain('inner2')
  })

  it('works if the trash had no room, or the outer one went too', () => {
    const deleted = remove(START, 'gone', ['a', 'b'])
    const since = remove({ ...deleted.manifest, trash: [] }, 'outer').manifest
    const undone = undoCollectionDelete(since, deleted)
    expect(places(undone)).toMatchObject({ a: 'gone', b: 'gone' })
    expect(tree(undone)).toContain('gone')
    expect(tree(undone)).toContain('-inner1')
    expect(undone.collections!.map((c) => c.id)).not.toContain('outer')
  })
})
