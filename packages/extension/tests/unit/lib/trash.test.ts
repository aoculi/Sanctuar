import { beforeEach, describe, expect, it, vi } from 'vitest'

import { threeWayMerge, undoRollback } from '@/lib/conflictResolution'
import { STORAGE_KEYS } from '@/lib/constants'
import { decryptManifest, encryptManifest } from '@/lib/manifest'
import {
  getCleanUpTime,
  getDaysLeft,
  getDeletionTime,
  moveToTrash,
  prepareForSave,
  removeFromTrash,
  restoreBookmarks,
  TRASH_DAYS
} from '@/lib/trash'
import type { ManifestV1, TrashedBookmark } from '@/lib/types'
import {
  getManifestSize,
  getVaultFullness,
  MANIFEST_MAX_SIZE
} from '@/lib/vaultSize'

import { seedChromeStorage } from '../../helpers/chrome-storage'
import { makeRealKeystore, makeSession } from '../../helpers/fixtures'
import { largeIcon, smallIcon, stubShrinkIcon } from '../../helpers/icons'
import { bookmark, collection, manifest, T0, tag } from '../../helpers/manifest'

vi.mock('@/lib/icons', async (original) => ({
  ...(await original<typeof import('@/lib/icons')>()),
  shrinkIcon: vi.fn()
}))

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

const trashed = (
  id: string,
  deleted_at = T0 + 10,
  overrides: Partial<TrashedBookmark> = {}
): TrashedBookmark => ({ ...bookmark(id, overrides), deleted_at })

const ids = (list: { id: string }[] = []) => list.map((entry) => entry.id)
/** "a b | c": a and b in the list, c in the trash */
const places = (m: ManifestV1) =>
  `${ids(m.items).sort().join(' ')} | ${ids(m.trash).sort().join(' ')}`.trim()
/** What an extension from before the trash makes of a manifest it loads */
const asOldExtension = ({ trash: _, ...rest }: ManifestV1): ManifestV1 => rest

describe('moving bookmarks', () => {
  const full = bookmark('a', {
    note: 'a note',
    description: 'about a',
    picture: 'https://a.example/icon.png',
    tags: ['t', 'u'],
    collectionId: 'c',
    pinned: true,
    hidden: true,
    order: 4,
    created_at: 5,
    updated_at: 6
  })
  const start = manifest({
    items: [full, bookmark('b')],
    tags: [tag('t'), tag('u')],
    collections: [collection('c')]
  })

  it('brings a bookmark back exactly as it was', () => {
    const deleted = moveToTrash(start, ['a'], 50)
    expect(deleted.items).toEqual([bookmark('b')])
    expect(deleted.trash).toEqual([{ ...full, deleted_at: 50 }])

    const restored = restoreBookmarks(deleted, deleted.trash!)
    expect(restored.items).toEqual([bookmark('b'), full])
    expect(restored).not.toHaveProperty('trash')
  })

  it('leaves out the tags and the collection that are gone', () => {
    const deleted = moveToTrash(start, ['a'], 50)
    const later = { ...deleted, tags: [tag('u')], collections: [] }
    const [, restored] = restoreBookmarks(later, deleted.trash!).items
    const { collectionId: _, ...rest } = full
    expect(restored).toEqual({ ...rest, tags: ['u'] })
    expect(restored).not.toHaveProperty('collectionId')
  })

  it('restores from a copy, when the trash had no room for it', () => {
    const gone = { ...start, items: [bookmark('b')] }
    expect(restoreBookmarks(gone, [full]).items).toEqual([bookmark('b'), full])
  })

  it('leaves a bookmark alone that is already back', () => {
    const edited = bookmark('a', { title: 'edited elsewhere' })
    const m = manifest({ items: [edited] })
    expect(restoreBookmarks(m, [full]).items).toEqual([edited])
  })

  it('restores what the trash has, if it is newer than the copy', () => {
    const edited = bookmark('a', { title: 'edited since' })
    const m = manifest({ trash: [{ ...edited, deleted_at: 90 }] })
    expect(restoreBookmarks(m, [full]).items).toEqual([edited])
  })

  it('deletes for good without touching the rest', () => {
    const m = manifest({
      items: [bookmark('a')],
      trash: [trashed('b'), trashed('c')]
    })
    expect(places(removeFromTrash(m, ['b', 'a']))).toBe('a | c')
    expect(removeFromTrash(m, ['b', 'c'])).not.toHaveProperty('trash')
  })
})

describe('merging', () => {
  const live = (o = {}) => manifest({ items: [bookmark('a', o)] })
  const inTrash = (at?: number, o = {}) =>
    manifest({ trash: [trashed('a', at, o)] })
  const gone = manifest()
  const edit = { title: 'edited', updated_at: T0 + 5 }

  it.each<[string, ManifestV1, ManifestV1, ManifestV1, string]>([
    ['deleted here', live(), inTrash(), live(), '| a'],
    ['deleted here, edited there', live(), inTrash(), live(edit), 'a |'],
    ['deleted on both', live(), inTrash(20), inTrash(30), '| a'],
    ['deleted here, gone for good there', live(), inTrash(), gone, '|'],
    ['restored here', inTrash(), live(), inTrash(), 'a |'],
    ['restored here, gone for good there', inTrash(), live(), gone, 'a |'],
    ['restored on both', inTrash(), live(), live(), 'a |'],
    [
      'restored here, deleted again there',
      inTrash(20),
      live(),
      inTrash(30),
      'a |'
    ],
    ['gone for good here', inTrash(), gone, inTrash(), '|'],
    ['gone for good on both', inTrash(), gone, gone, '|']
  ])('%s', (_, base, local, remote, expected) => {
    for (const [l, r] of [
      [local, remote],
      [remote, local]
    ]) {
      const { merged } = threeWayMerge({ base, local: l, remote: r })
      expect(places(merged)).toBe(expected.trim())
      expect(merged.items.some((item) => 'deleted_at' in item)).toBe(false)
    }
  })

  it('keeps the edit, and the last time it was deleted', () => {
    const edited = threeWayMerge({
      base: live(),
      local: inTrash(),
      remote: live(edit)
    }).merged
    expect(edited.items[0]).toMatchObject(edit)

    const both = threeWayMerge({
      base: live(),
      local: inTrash(20),
      remote: inTrash(30)
    }).merged
    expect(both.trash![0].deleted_at).toBe(30)
  })

  it('does not count losing a deleted tag, or a new order, as an edit', () => {
    const base = manifest({
      items: [bookmark('a', { tags: ['t'] })],
      tags: [tag('t')]
    })
    const local = moveToTrash(base, ['a'], 50)
    const remote = manifest({ items: [bookmark('a', { order: 3 })] })
    expect(places(threeWayMerge({ base, local, remote }).merged)).toBe('| a')
  })

  it('restores without a tag and a collection deleted on another device', () => {
    const links = { tags: ['t', 'u'], collectionId: 'c' }
    const base = manifest({
      trash: [trashed('a', 20, links)],
      tags: [tag('t'), tag('u')],
      collections: [collection('c')]
    })
    const { merged } = threeWayMerge({
      base,
      local: restoreBookmarks(base, base.trash!),
      remote: { ...base, tags: [tag('u')], collections: [] }
    })
    expect(merged.items).toEqual([bookmark('a', { tags: ['u'] })])
    expect(merged.tags).toEqual([tag('u')])
    expect(merged.collections).toEqual([])
  })

  it('does not bring back from an old backup what is in the trash', () => {
    const known = manifest({
      items: [bookmark('restored')],
      trash: [trashed('a', 500 + T0)]
    })
    const backup = manifest({
      items: [bookmark('a')],
      trash: [trashed('restored')]
    })
    expect(places(undoRollback(known, backup))).toBe('restored | a')
    // Edited on another device since the backup was restored
    const edited = manifest({
      items: [bookmark('a', { updated_at: T0 + 900 })]
    })
    expect(places(undoRollback(known, edited))).toBe('a restored |')
  })

  it('only ever changes what someone did, over random histories', () => {
    let seed = 7
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return Math.floor((seed / 2 ** 31) * n)
    }
    const pick = <T>(list: T[]) => list[random(list.length)]

    for (let run = 0; run < 100; run++) {
      let server = manifest({
        items: Array.from({ length: 6 }, (_, i) =>
          bookmark(`b${i}`, { tags: [`t${i % 3}`], collectionId: `c${i % 2}` })
        ),
        tags: [tag('t0'), tag('t1'), tag('t2')],
        collections: [collection('c0'), collection('c1')]
      })
      // The last one has an extension from before the trash, in half the runs
      const devices = [server, server, server]
      const isOld = (d: number) => run % 2 === 1 && d === 2

      for (let step = 1; step <= 25; step++) {
        const d = random(3)
        const now = T0 + step * 10
        const base = devices[d]
        const item = pick(base.items)
        const entry = pick(base.trash ?? [])
        let local = base
        let target: string | undefined
        let action = pick([
          'add',
          'edit',
          'delete',
          'delete',
          'restore',
          'purge',
          'empty',
          'unlink'
        ])
        if (action === 'add') {
          target = `n${step}`
          local = { ...base, items: [...base.items, bookmark(target)] }
        } else if (action === 'edit' && item) {
          target = item.id
          local = {
            ...base,
            items: base.items.map((i) =>
              i === item ? { ...i, title: `s${step}`, updated_at: now } : i
            )
          }
        } else if (action === 'delete' && item) {
          target = item.id
          local = isOld(d)
            ? { ...base, items: base.items.filter((i) => i !== item) }
            : moveToTrash(base, [item.id], now)
        } else if (action === 'restore' && entry) {
          target = entry.id
          local = restoreBookmarks(base, [entry])
        } else if (action === 'purge' && entry) {
          target = entry.id
          local = removeFromTrash(base, [entry.id])
        } else if (action === 'empty') {
          local = removeFromTrash(base, ids(base.trash))
        } else if (action === 'unlink' && base.tags!.length > 0) {
          const t = pick(base.tags!)
          local = {
            ...base,
            tags: base.tags!.filter((x) => x !== t),
            items: base.items.map((i) => ({
              ...i,
              tags: i.tags.filter((id) => id !== t.id)
            }))
          }
        } else {
          action = 'none'
        }

        const seen = isOld(d) ? asOldExtension(server) : server
        const next = threeWayMerge({ base, local, remote: seen }).merged
        const context = `run ${run}, step ${step}: ${action} ${target} on ${d}`

        const all = [...ids(next.items), ...ids(next.trash)]
        expect(new Set(all).size, context).toBe(all.length)

        // Nobody else's bookmarks go anywhere, or come back from nowhere
        const emptied = action === 'empty' ? ids(base.trash) : []
        const place = (m: ManifestV1, id: string) =>
          ids(m.items).includes(id)
            ? 'list'
            : ids(m.trash).includes(id)
              ? 'trash'
              : 'nowhere'
        for (const id of new Set([
          ...all,
          ...ids(server.items),
          ...ids(server.trash)
        ])) {
          if (id === target) continue
          const before = place(server, id)
          const expected =
            before === 'trash' && (isOld(d) || emptied.includes(id))
              ? 'nowhere'
              : before
          expect(place(next, id), `${context}, ${id}`).toBe(expected)
          if (action === 'unlink' || expected === 'nowhere') continue
          const entryOf = (m: ManifestV1) =>
            [...m.items, ...(m.trash ?? [])].find((e) => e.id === id)
          expect(entryOf(next), `${context}, ${id}`).toEqual(entryOf(server))
        }
        if (target) {
          const after = place(next, target)
          if (['add', 'edit', 'restore'].includes(action)) {
            expect(after, context).toBe('list')
          }
          if (action === 'purge' && place(server, target) !== 'list') {
            expect(after, context).toBe('nowhere')
          }
          if (action === 'delete' && place(server, target) === 'nowhere') {
            expect(after, context).toBe('nowhere')
          }
        }
        for (const i of next.items) {
          expect(i.tags.every((id) => ids(next.tags).includes(id))).toBe(true)
          expect(i).not.toHaveProperty('deleted_at')
        }

        server = next
        devices[d] = next
      }
    }
  })
})

describe('time', () => {
  const now = Date.now()
  const withServerTime = (time: number) =>
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({ expiresAt: time + HOUR })
    })

  it('removes what expired at the next save, and nothing else', async () => {
    withServerTime(now)
    const old = now - TRASH_DAYS * DAY
    const saved = await prepareForSave(
      manifest({
        items: [bookmark('a')],
        trash: [trashed('due', old - 1), trashed('not-due', old + HOUR)]
      })
    )
    expect(places(saved)).toBe('a | not-due')
  })

  it('does not trust a clock that is ahead of the server', async () => {
    withServerTime(now - 60 * DAY)
    expect(await getCleanUpTime()).toBeLessThan(now - 59 * DAY)
    const m = manifest({ trash: [trashed('a', now - 61 * DAY)] })
    expect(places(await prepareForSave(m))).toBe('| a')
  })

  it('does not date a deletion in the past when the clock is late', async () => {
    withServerTime(now + 60 * DAY)
    expect(await getDeletionTime()).toBeGreaterThan(now + 59 * DAY)
    withServerTime(now)
    expect(await getDeletionTime()).toBeLessThan(now + HOUR)
  })

  it('corrects a date in the future, or it would stay for longer', async () => {
    withServerTime(now)
    const m = manifest({
      trash: [trashed('ahead', now + 400 * DAY), trashed('ok', now + HOUR)]
    })
    const [ahead, ok] = (await prepareForSave(m)).trash!
    expect(Math.abs(ahead.deleted_at - now)).toBeLessThan(2 * HOUR)
    expect(ok.deleted_at).toBe(now + HOUR)
  })

  it.each([
    ['the clock and the session are both late', -400 * DAY, -35 * DAY],
    ['only the clock is late', -400 * DAY, 0],
    ['only the session is old', 0, -35 * DAY]
  ])('leaves the dates alone when %s', async (_, clock, session) => {
    withServerTime(now + session)
    vi.spyOn(Date, 'now').mockReturnValue(now + clock)
    const trash = [trashed('a', now - DAY), trashed('b', now + 2 * DAY)]
    const saved = await prepareForSave(manifest({ trash })).finally(() =>
      vi.mocked(Date.now).mockRestore()
    )
    expect(saved.trash).toEqual(trash)
  })

  it('works without a session', async () => {
    expect(await getDeletionTime()).toBeGreaterThanOrEqual(now)
    expect(await getCleanUpTime()).toBeGreaterThanOrEqual(now)
  })

  it('counts the days left', () => {
    expect(getDaysLeft(trashed('a', now), now)).toBe(30)
    expect(getDaysLeft(trashed('a', now - 3 * DAY), now)).toBe(27)
    expect(getDaysLeft(trashed('a', now - 30 * DAY + 1), now)).toBe(1)
    expect(getDaysLeft(trashed('a', now - 90 * DAY), now)).toBe(1)
    expect(getDaysLeft(trashed('a', now + 90 * DAY), now)).toBe(30)
  })
})

describe('size', () => {
  beforeEach(stubShrinkIcon)
  const now = Date.now()
  const note = (bytes: number) => ({ note: 'x'.repeat(bytes) })

  it('gives up the oldest of the trash to save the rest', async () => {
    const full = manifest({
      items: [bookmark('a', note(3_000_000)), bookmark('new', note(500_000))],
      trash: [
        trashed('old', now - 3, note(900_000)),
        trashed('older', now - 4, note(900_000)),
        trashed('last', now - 1, note(900_000))
      ]
    })
    const saved = await prepareForSave(full)
    expect(places(saved)).toBe('a new | last')
    expect(getManifestSize(saved)).toBeLessThanOrEqual(MANIFEST_MAX_SIZE)
  })

  it('uses the room there is to the last byte', async () => {
    const base = manifest({
      items: [bookmark('a')],
      trash: [trashed('x', now - 2), trashed('y', now - 1)]
    })
    const padding = MANIFEST_MAX_SIZE - getManifestSize(base)
    const exact = { ...base, items: [bookmark('a', note(padding))] }
    expect(getManifestSize(exact)).toBe(MANIFEST_MAX_SIZE)
    expect(places(await prepareForSave(exact))).toBe('a | x y')
    const over = { ...base, items: [bookmark('a', note(padding + 1))] }
    expect(places(await prepareForSave(over))).toBe('a | y')
  })

  it('makes room when a bookmark is deleted from a full vault', async () => {
    const items = Array.from({ length: 50 }, (_, i) =>
      bookmark(`b${i}`, note(99_800))
    )
    const full = manifest({ items })
    expect(getVaultFullness(full)).toBe(99)

    const saved = await prepareForSave(moveToTrash(full, ['b0', 'b1'], now))
    expect(getVaultFullness(saved)).toBe(95)
    const added = {
      ...saved,
      items: [...saved.items, bookmark('new', note(190_000))]
    }
    const after = await prepareForSave(added)
    expect(getManifestSize(after)).toBeLessThanOrEqual(MANIFEST_MAX_SIZE)
    expect(after.items).toHaveLength(49)
  })

  it('never touches the icons of the list to keep the trash', async () => {
    const svg = `data:image/svg+xml,<svg><style>@media (prefers-color-scheme: dark){}</style>${'x'.repeat(2_000)}</svg>`
    const broken = largeIcon('broken')
    const m = manifest({
      items: [
        bookmark('a', { picture: svg, ...note(4_000_000) }),
        bookmark('b', { picture: broken })
      ],
      trash: [trashed('t', now, note(1_500_000))]
    })
    const saved = await prepareForSave(m)
    expect(saved).toEqual({ ...m, trash: undefined })
  })

  it('shrinks the icons in the trash too', async () => {
    const picture = largeIcon('a')
    const saved = await prepareForSave(
      manifest({ trash: [trashed('t', now, { picture })] })
    )
    expect(saved.trash![0]).toEqual(
      trashed('t', now, { picture: smallIcon(picture) })
    )
  })

  it('handles thousands at once', async () => {
    const many = manifest({
      items: Array.from({ length: 3_000 }, (_, i) =>
        bookmark(`b${i}`, note(1_500))
      )
    })
    const start = performance.now()
    const deleted = await prepareForSave(
      moveToTrash(many, ids(many.items), now)
    )
    const restored = restoreBookmarks(deleted, deleted.trash!)
    expect(restored.items).toHaveLength(3_000)
    expect(performance.now() - start).toBeLessThan(2_000)
  })
})

describe('on disk', () => {
  beforeEach(() => {
    seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: makeRealKeystore() })
  })
  const roundTrip = async (m: unknown) =>
    decryptManifest(await encryptManifest(m as ManifestV1, 2))

  it('survives being encrypted, without broken entries', async () => {
    const good = trashed('b')
    const loaded = await roundTrip({
      ...manifest({ items: [bookmark('a')] }),
      trash: [good, trashed('a'), bookmark('no-date'), null, { deleted_at: 1 }]
    })
    expect(loaded.items).toEqual([bookmark('a')])
    expect(loaded.trash).toEqual([good])
    expect(
      (await roundTrip({ ...manifest(), trash: 'x' })).trash
    ).toBeUndefined()
  })
})
