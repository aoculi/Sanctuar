import { describe, expect, it } from 'vitest'

import { threeWayMerge } from '@/lib/conflictResolution'
import type { Bookmark, Collection, ManifestV1, Tag } from '@/lib/types'

import { bookmark, collection, manifest, T0, tag } from '../../helpers/manifest'

type Lists = Partial<Pick<ManifestV1, 'items' | 'tags' | 'collections'>>

const merge = (base: Lists, local: Lists, remote: Lists) =>
  threeWayMerge({
    base: manifest(base),
    local: manifest(local),
    remote: manifest({ version: 2, ...remote })
  }).merged

const ids = (list: { id: string }[] | undefined) =>
  (list ?? []).map((entry) => entry.id).sort()

const byId = <T extends { id: string }>(list: T[] | undefined, id: string) =>
  (list ?? []).find((entry) => entry.id === id)

/**
 * The same add / edit / delete table for the three lists, run with each side
 * (local = this device, remote = the server) in turn.
 */
const LISTS = [
  {
    key: 'items' as const,
    make: bookmark as (id: string, o?: object) => Bookmark,
    edit: { title: 'edited', updated_at: T0 + 1 },
    otherEdit: { note: 'other', updated_at: T0 + 2 }
  },
  {
    key: 'tags' as const,
    make: tag as (id: string, o?: object) => Tag,
    edit: { name: 'edited', updated_at: T0 + 1 },
    otherEdit: { color: '#ff0000', updated_at: T0 + 2 }
  },
  {
    key: 'collections' as const,
    make: collection as (id: string, o?: object) => Collection,
    edit: { name: 'edited', updated_at: T0 + 1 },
    otherEdit: { icon: 'Star', updated_at: T0 + 2 }
  }
]

describe.each(LISTS)(
  'threeWayMerge: $key',
  ({ key, make, edit, otherEdit }) => {
    const lists = (...entries: object[]) => ({ [key]: entries }) as Lists
    const base = lists(make('a'), make('b'))

    describe.each(['local', 'remote'] as const)(
      'changed on %s only',
      (side) => {
        const run = (changed: Lists) =>
          side === 'local'
            ? merge(base, changed, base)
            : merge(base, base, changed)

        it('keeps an added entry', () => {
          const merged = run(lists(make('a'), make('b'), make('new')))
          expect(ids(merged[key])).toEqual(['a', 'b', 'new'])
        })

        it('keeps an edit', () => {
          const merged = run(lists(make('a', edit), make('b')))
          expect(byId<object & { id: string }>(merged[key], 'a')).toMatchObject(
            edit
          )
        })

        it('applies a deletion', () => {
          expect(ids(run(lists(make('b')))[key])).toEqual(['b'])
        })
      }
    )

    it('keeps entries added on both sides', () => {
      const merged = merge(
        base,
        lists(make('a'), make('b'), make('l')),
        lists(make('a'), make('b'), make('r'))
      )
      expect(ids(merged[key])).toEqual(['a', 'b', 'l', 'r'])
    })

    it('applies deletions from both sides', () => {
      expect(ids(merge(base, lists(make('b')), lists(make('a')))[key])).toEqual(
        []
      )
      expect(ids(merge(base, lists(make('b')), lists(make('b')))[key])).toEqual(
        ['b']
      )
    })

    it('combines edits to different fields of one entry', () => {
      const edited = make('a', edit)
      const other = make('a', otherEdit)
      for (const merged of [
        merge(base, lists(edited, make('b')), lists(other, make('b'))),
        merge(base, lists(other, make('b')), lists(edited, make('b')))
      ]) {
        expect(byId<object & { id: string }>(merged[key], 'a')).toMatchObject({
          ...edit,
          ...otherEdit
        })
      }
    })

    it('keeps the latest value when both sides edited the same field', () => {
      const field = key === 'items' ? 'title' : 'name'
      const older = make('a', { [field]: 'older', updated_at: T0 + 1 })
      const newer = make('a', { [field]: 'newer', updated_at: T0 + 2 })
      for (const [local, remote] of [
        [older, newer],
        [newer, older]
      ]) {
        const result = threeWayMerge({
          base: manifest(base),
          local: manifest(lists(local, make('b'))),
          remote: manifest(lists(remote, make('b')))
        })
        expect(
          byId<object & { id: string }>(result.merged[key], 'a')
        ).toMatchObject({ [field]: 'newer' })
        expect(result.hasConflicts).toBe(true)
      }
    })

    it('keeps the server value when the same field was edited at the same time', () => {
      const field = key === 'items' ? 'title' : 'name'
      const merged = merge(
        base,
        lists(make('a', { [field]: 'local' }), make('b')),
        lists(make('a', { [field]: 'remote' }), make('b'))
      )
      expect(byId<object & { id: string }>(merged[key], 'a')).toMatchObject({
        [field]: 'remote'
      })
    })

    it('keeps an entry deleted on one side and edited on the other', () => {
      const edited = lists(make('a', edit), make('b'))
      const deleted = lists(make('b'))
      for (const merged of [
        merge(base, deleted, edited),
        merge(base, edited, deleted)
      ]) {
        expect(byId<object & { id: string }>(merged[key], 'a')).toMatchObject(
          edit
        )
      }
    })

    it('does not let a reorder or a bare timestamp bring a deleted entry back', () => {
      const touched = lists(
        make('a', { order: 4, updated_at: T0 + 5 }),
        make('b', { order: 3 })
      )
      const deleted = lists(make('b'))
      expect(ids(merge(base, deleted, touched)[key])).toEqual(['b'])
      expect(ids(merge(base, touched, deleted)[key])).toEqual(['b'])
    })
  }
)

describe('threeWayMerge: bookmark icons', () => {
  const before = { items: [bookmark('a', { picture: 'big' })] }
  const converted = bookmark('a', { picture: 'small', updated_at: T0 + 1 })

  it('does not let a new icon bring a deleted bookmark back', () => {
    const changed = { items: [converted] }
    expect(merge(before, {}, changed).items).toEqual([])
    expect(merge(before, changed, {}).items).toEqual([])
  })

  it('keeps a new icon when the other side edited the bookmark', () => {
    const edited = {
      items: [bookmark('a', { picture: 'big', title: 'x', updated_at: T0 + 2 })]
    }
    for (const merged of [
      merge(before, { items: [converted] }, edited),
      merge(before, edited, { items: [converted] })
    ]) {
      expect(merged.items[0]).toMatchObject({ picture: 'small', title: 'x' })
    }
  })
})

describe('threeWayMerge: bookmark tags', () => {
  const tags = [tag('t1'), tag('t2'), tag('t3')]

  it('combines tags added and removed on each side', () => {
    const merged = merge(
      { tags, items: [bookmark('a', { tags: ['t1'] })] },
      {
        tags,
        items: [bookmark('a', { tags: ['t1', 't2'], updated_at: T0 + 1 })]
      },
      { tags, items: [bookmark('a', { tags: ['t3'], updated_at: T0 + 2 })] }
    )
    expect([...merged.items[0].tags].sort()).toEqual(['t2', 't3'])
  })

  // deleteTag removes the id from every bookmark without touching updated_at
  it('keeps the removal of a deleted tag when the bookmark was edited remotely', () => {
    const merged = merge(
      { tags, items: [bookmark('a', { tags: ['t1', 't2'] })] },
      { tags: tags.slice(1), items: [bookmark('a', { tags: ['t2'] })] },
      {
        tags,
        items: [
          bookmark('a', { tags: ['t1', 't2'], title: 'x', updated_at: T0 + 9 })
        ]
      }
    )
    expect(ids(merged.tags)).toEqual(['t2', 't3'])
    expect(merged.items[0]).toMatchObject({ title: 'x', tags: ['t2'] })
  })

  it('keeps a deleted tag the other side just put on a bookmark', () => {
    const base = { tags, items: [bookmark('a')] }
    const deleted = { tags: tags.slice(1), items: [bookmark('a')] }
    const used = {
      tags,
      items: [bookmark('a'), bookmark('new', { tags: ['t1'] })]
    }
    for (const merged of [
      merge(base, deleted, used),
      merge(base, used, deleted)
    ]) {
      expect(ids(merged.tags)).toEqual(['t1', 't2', 't3'])
      expect(byId(merged.items, 'new')?.tags).toEqual(['t1'])
    }
  })

  it('restores the bookmarks of a deleted tag that the other side renamed', () => {
    const base = { tags, items: [bookmark('a', { tags: ['t1', 't2'] })] }
    const deleted = {
      tags: tags.slice(1),
      items: [bookmark('a', { tags: ['t2'] })]
    }
    const renamed = {
      ...base,
      tags: [tag('t1', { name: 'renamed' }), ...tags.slice(1)]
    }
    for (const merged of [
      merge(base, deleted, renamed),
      merge(base, renamed, deleted)
    ]) {
      expect(byId(merged.tags, 't1')?.name).toBe('renamed')
      expect([...merged.items[0].tags].sort()).toEqual(['t1', 't2'])
    }
  })

  it('does not count a removed tag as an edit of a deleted bookmark', () => {
    const base = { tags, items: [bookmark('a', { tags: ['t1'] })] }
    const tagDeleted = { tags: tags.slice(1), items: [bookmark('a')] }
    const bookmarkDeleted = { tags, items: [] }
    expect(merge(base, tagDeleted, bookmarkDeleted).items).toEqual([])
    expect(merge(base, bookmarkDeleted, tagDeleted).items).toEqual([])
  })
})

describe('threeWayMerge: manual order', () => {
  // reorderBookmarks changes `order` without touching updated_at
  it('keeps a local reorder when the same bookmarks were edited remotely', () => {
    const merged = merge(
      { items: [bookmark('a', { order: 0 }), bookmark('b', { order: 1 })] },
      { items: [bookmark('a', { order: 1 }), bookmark('b', { order: 0 })] },
      {
        items: [
          bookmark('a', { order: 0, title: 'x', updated_at: T0 + 9 }),
          bookmark('b', { order: 1 })
        ]
      }
    )
    expect(byId(merged.items, 'a')).toMatchObject({ order: 1, title: 'x' })
    expect(byId(merged.items, 'b')).toMatchObject({ order: 0 })
  })

  it('uses the server order when both sides moved the same bookmark', () => {
    const merged = merge(
      { items: [bookmark('a', { order: 0 })] },
      { items: [bookmark('a', { order: 1, title: 'x', updated_at: T0 + 9 })] },
      { items: [bookmark('a', { order: 2 })] }
    )
    expect(merged.items[0]).toMatchObject({ order: 2, title: 'x' })
  })

  it('does not mix two sequences when both sides reordered', () => {
    const inOrder = (...sequence: string[]) => ({
      items: ['a', 'b', 'c', 'd', 'e'].map((id) =>
        bookmark(id, { order: sequence.indexOf(id) })
      )
    })
    const orders = (lists: Lists) => lists.items?.map((item) => item.order)
    const base = inOrder('a', 'b', 'c', 'd', 'e')
    const remote = inOrder('b', 'a', 'c', 'd', 'e')

    const overlapping = merge(base, inOrder('e', 'a', 'b', 'c', 'd'), remote)
    expect(orders(overlapping)).toEqual(orders(remote))

    // Moves that do not touch the same bookmarks are both kept
    const apart = merge(base, inOrder('a', 'b', 'c', 'e', 'd'), remote)
    expect(orders(apart)).toEqual(orders(inOrder('b', 'a', 'c', 'e', 'd')))
  })
})

describe('threeWayMerge: collection links', () => {
  it('keeps moving a bookmark to a collection, and out of one', () => {
    const collections = [collection('c')]
    const out = { collections, items: [bookmark('a')] }
    const inside = {
      collections,
      items: [bookmark('a', { collectionId: 'c' })]
    }
    expect(merge(out, inside, out).items[0].collectionId).toBe('c')
    expect(merge(inside, out, inside).items[0].collectionId).toBeUndefined()
  })

  it('uncategorizes bookmarks of a deleted collection', () => {
    const base = {
      collections: [collection('c')],
      items: [bookmark('a', { collectionId: 'c' })]
    }
    // deleteCollection also clears collectionId. Earlier versions set updated_at
    const deleted = {
      collections: [],
      items: [bookmark('a', { updated_at: T0 + 1 })]
    }
    const edited = {
      collections: [collection('c')],
      items: [
        bookmark('a', { collectionId: 'c', title: 'x', updated_at: T0 + 2 })
      ]
    }
    for (const merged of [
      merge(base, deleted, edited),
      merge(base, edited, deleted)
    ]) {
      expect(merged.collections).toEqual([])
      expect(merged.items[0].title).toBe('x')
      expect(merged.items[0].collectionId).toBeUndefined()
    }
  })

  // Earlier versions set updated_at on the bookmarks of a collection they delete
  it.each([
    ['', T0],
    [', by an earlier version of the extension', T0 + 9]
  ])(
    'keeps a move out of a collection deleted elsewhere%s',
    (_, updated_at) => {
      const base = {
        collections: [collection('c'), collection('d')],
        items: [
          bookmark('a', { collectionId: 'c' }),
          bookmark('b', { collectionId: 'c' })
        ]
      }
      const deleted = {
        collections: [collection('d')],
        items: [bookmark('a', { updated_at }), bookmark('b', { updated_at })]
      }
      const moved = {
        collections: base.collections,
        items: [
          bookmark('a', { collectionId: 'd', updated_at: T0 + 1 }),
          bookmark('b', { collectionId: 'c' })
        ]
      }
      for (const merged of [
        merge(base, deleted, moved),
        merge(base, moved, deleted)
      ]) {
        expect(ids(merged.collections)).toEqual(['d'])
        expect(byId(merged.items, 'a')?.collectionId).toBe('d')
        expect(byId(merged.items, 'b')?.collectionId).toBeUndefined()
      }
    }
  )

  it('keeps a deleted collection the other side just put something in', () => {
    const base = { collections: [collection('c')], items: [] }
    const deleted = { collections: [], items: [] }
    const withBookmark = {
      ...base,
      items: [bookmark('new', { collectionId: 'c' })]
    }
    const withChild = {
      collections: [collection('c'), collection('child', { parentId: 'c' })]
    }
    for (const used of [withBookmark, withChild]) {
      expect(ids(merge(base, deleted, used).collections)).toContain('c')
      expect(ids(merge(base, used, deleted).collections)).toContain('c')
    }
  })

  it('restores the bookmarks of a deleted collection the other side renamed', () => {
    const base = {
      collections: [collection('c')],
      items: [bookmark('a', { collectionId: 'c' })]
    }
    const deleted = {
      collections: [],
      items: [bookmark('a', { updated_at: T0 + 1 })]
    }
    const renamed = {
      ...base,
      collections: [collection('c', { name: 'renamed', updated_at: T0 + 2 })]
    }
    for (const merged of [
      merge(base, deleted, renamed),
      merge(base, renamed, deleted)
    ]) {
      expect(merged.collections?.[0].name).toBe('renamed')
      expect(merged.items[0].collectionId).toBe('c')
    }
  })

  it('unlinks an edited bookmark that outlives its deleted collection', () => {
    const base = {
      collections: [collection('c')],
      items: [bookmark('a', { collectionId: 'c' })]
    }
    const edited = {
      collections: [collection('c')],
      items: [
        bookmark('a', { collectionId: 'c', note: 'x', updated_at: T0 + 1 })
      ]
    }
    for (const merged of [merge(base, edited, {}), merge(base, {}, edited)]) {
      expect(ids(merged.items)).toEqual(['a'])
      expect(merged.collections).toEqual([])
      expect(merged.items[0].collectionId).toBeUndefined()
    }
  })

  it('moves a surviving child to the top level when its parent is deleted', () => {
    const base = {
      collections: [collection('p'), collection('c', { parentId: 'p' })]
    }
    const merged = merge(
      base,
      { collections: [] },
      {
        collections: [
          collection('p'),
          collection('c', { parentId: 'p', name: 'x' })
        ]
      }
    )
    expect(ids(merged.collections)).toEqual(['c'])
    expect(merged.collections?.[0].parentId).toBeUndefined()
  })

  it('never nests two collections inside each other', () => {
    const merged = merge(
      { collections: [collection('a'), collection('b')] },
      { collections: [collection('a', { parentId: 'b' }), collection('b')] },
      { collections: [collection('a'), collection('b', { parentId: 'a' })] }
    )
    expect(ids(merged.collections)).toEqual(['a', 'b'])
    expect(merged.collections?.filter((c) => !c.parentId)).toHaveLength(1)
  })
})

describe('threeWayMerge: whole manifest', () => {
  it('does not take an empty value for an edit', () => {
    const before = bookmark('a', { note: undefined, pinned: undefined })
    const saved = bookmark('a', { note: '', pinned: false, updated_at: T0 + 1 })
    expect(merge({ items: [before] }, { items: [saved] }, {}).items).toEqual([])
    expect(merge({ items: [before] }, {}, { items: [saved] }).items).toEqual([])
  })

  it('copes with a bookmark that has no tags list', () => {
    const { tags: _, ...broken } = bookmark('a')
    const items = [broken as Bookmark]
    const added = [...items, bookmark('b', { tags: ['t'] })]
    expect(ids(merge({ items }, { items: added }, { items }).items)).toEqual([
      'a',
      'b'
    ])
    expect(ids(merge({ items }, { items }, { items: added }).items)).toEqual([
      'a',
      'b'
    ])
    expect(ids(merge({}, {}, { items }).items)).toEqual(['a'])
  })

  it('returns the other side untouched when only one side changed', () => {
    const base = manifest({
      items: [bookmark('a', { tags: ['t'], collectionId: 'c' }), bookmark('b')],
      tags: [tag('t')],
      collections: [collection('c')]
    })
    const changed = manifest({
      items: [bookmark('b', { title: 'x' }), bookmark('n', { tags: ['t2'] })],
      tags: [tag('t2')],
      collections: []
    })
    for (const input of [
      { base, local: changed, remote: base },
      { base, local: base, remote: changed }
    ]) {
      const { merged, hasConflicts } = threeWayMerge(input)
      expect(merged).toEqual(changed)
      expect(hasConflicts).toBe(false)
    }
  })

  it('does not modify its inputs, and copes with missing lists', () => {
    const base = { version: 1, items: [bookmark('a', { tags: ['t'] })] }
    const local = { version: 1, items: [], tags: [tag('t')] }
    const remote = { version: 2, items: [bookmark('a', { tags: [] })] }
    const before = structuredClone({ base, local, remote })
    const { merged } = threeWayMerge({ base, local, remote })
    expect({ base, local, remote }).toEqual(before)
    expect(ids(merged.tags)).toEqual(['t'])
    expect(merged.version).toBe(2)
  })

  // Two devices making random changes from the same starting point
  it('never loses an addition or leaves a broken link, over random histories', () => {
    let seed = 1
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    const pick = <T>(list: T[]): T | undefined => list[random(list.length || 1)]

    for (let run = 0; run < 2000; run++) {
      const base = manifest({
        tags: ['t0', 't1', 't2'].map((id) => tag(id)),
        collections: ['c0', 'c1', 'c2', 'c3'].map((id, i) =>
          collection(id, { parentId: i && random(2) ? `c${i - 1}` : undefined })
        ),
        items: Array.from({ length: 5 }, (_, i) =>
          bookmark(`b${i}`, {
            tags: random(2) ? [`t${random(3)}`] : [],
            collectionId: random(2) ? `c${random(4)}` : undefined
          })
        )
      })

      const evolve = (side: string) => {
        const m = structuredClone(base) as Required<ManifestV1>
        const added: string[] = []
        for (let step = 0; step < 4; step++) {
          const now = T0 + 1 + random(50)
          const id = `${side}${step}`
          const b = pick(m.items)
          const t = pick(m.tags)
          const c = pick(m.collections)
          switch (random(9)) {
            case 0:
              m.items.push(
                bookmark(id, { tags: t ? [t.id] : [], collectionId: c?.id })
              )
              added.push(id)
              break
            case 1:
              m.tags.push(tag(id))
              added.push(id)
              break
            case 2:
              m.collections.push(collection(id, { parentId: c?.id }))
              added.push(id)
              break
            case 3:
              if (b) Object.assign(b, { title: id, updated_at: now })
              break
            case 4:
              m.items = m.items.filter((x) => x !== b)
              break
            case 5:
              if (!t) break
              m.tags = m.tags.filter((x) => x !== t)
              m.items.forEach(
                (x) => (x.tags = x.tags.filter((y) => y !== t.id))
              )
              break
            case 6:
              if (!c || m.collections.some((x) => x.parentId === c.id)) break
              m.collections = m.collections.filter((x) => x !== c)
              m.items.forEach((x) => {
                if (x.collectionId === c.id) delete x.collectionId
              })
              break
            case 7: {
              // Move a collection, refusing cycles like the app does
              if (!b || !c) break
              const parent = pick(m.collections)
              let p = parent
              while (p && p !== c) {
                p = m.collections.find((x) => x.id === p!.parentId)
              }
              if (parent && !p) Object.assign(c, { parentId: parent.id })
              break
            }
            default:
              if (b) Object.assign(b, { collectionId: c?.id, updated_at: now })
          }
        }
        // Entries this side added and still has
        const kept = [...m.items, ...m.tags, ...m.collections].map((x) => x.id)
        return { m, added: added.filter((id) => kept.includes(id)) }
      }

      const local = evolve('l')
      const remote = evolve('r')
      const { merged } = threeWayMerge({
        base,
        local: local.m,
        remote: remote.m
      })

      const tagIds = new Set(ids(merged.tags))
      const collectionIds = new Set(ids(merged.collections))
      const all = [...ids(merged.items), ...tagIds, ...collectionIds]
      expect(new Set(all).size).toBe(all.length)
      expect(all).toEqual(
        expect.arrayContaining([...local.added, ...remote.added])
      )

      for (const item of merged.items) {
        expect(item.tags.every((id) => tagIds.has(id))).toBe(true)
        if (item.collectionId) {
          expect(collectionIds.has(item.collectionId)).toBe(true)
        }
      }
      for (const c of merged.collections!) {
        const seen = new Set<string>()
        let current: Collection | undefined = c
        while (current) {
          expect(seen.has(current.id)).toBe(false)
          seen.add(current.id)
          const parentId: string | undefined = current.parentId
          if (parentId) expect(collectionIds.has(parentId)).toBe(true)
          current = parentId ? byId(merged.collections, parentId) : undefined
        }
      }
    }
  })
})
