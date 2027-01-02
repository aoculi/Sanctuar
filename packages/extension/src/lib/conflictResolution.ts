/**
 * Three-way merge of the manifest, used when another device saved first.
 *
 * `base` is the last version both sides knew, `local` is what this device wants
 * to save, `remote` is what the server now has. Comparing each side with `base`
 * tells what that side really changed, so both sets of changes can be kept.
 *
 * Rules, the same for bookmarks, tags and collections:
 * - Added on either side: kept.
 * - Changed on one side: that change is kept, whatever the timestamps say.
 * - Changed on both sides: merged field by field (a bookmark's tags are merged
 *   tag by tag). If both changed the same field, the entry with the latest
 *   `updated_at` wins, and the server wins a tie.
 * - Reordered on both sides: if both moved the same bookmark, the server's
 *   sequence is used for all of them. Mixing two sequences gives one that
 *   nobody chose.
 * - Deleted on one side, untouched on the other: deleted.
 * - Deleted on one side, edited on the other: kept, with the edit. An entry too
 *   many is easy to delete again; a lost edit cannot be recovered. Adding
 *   something to a tag or collection counts as editing it. These do not count:
 *   a new `order`, `updated_at` or `picture` (the icon, which the extension sets
 *   by itself), and a bookmark losing its tag or collection, or a collection
 *   moving up, because the tag or collection it was in was deleted.
 * - Moved on one side, while the other deleted the collection it was in: moved.
 *
 * The trash is merged with the list, as one set of bookmarks:
 * - Deleted on one side: in the trash, also if both sides deleted it. Edited on
 *   the other side: kept in the list, with the edit, as above.
 * - Restored on one side: in the list, even if the other side deleted it for
 *   good or emptied the trash meanwhile. Nobody gets back what is gone for good.
 * - Deleted for good on one side, and not restored on the other: gone.
 *
 * Links are then repaired: bookmarks lose the tags and collections the merge
 * deleted, and a collection whose parent is gone moves up to the closest one that
 * is still there, or to the top level.
 */
import {
  asLive,
  joinTrash,
  mergeDeletedAt,
  splitTrash,
  type StoredBookmark
} from '@/lib/trash'
import type { Collection, ManifestV1, Tag } from '@/lib/types'

/**
 * Result of a three-way merge operation
 */
export type ConflictResolution = {
  merged: ManifestV1
  hasConflicts: boolean
  /** Fields changed on both sides, as `kind:id.field` (never their content) */
  conflicts: string[]
}

/**
 * Input for three-way merge
 */
export type ThreeWayMergeInput = {
  base: ManifestV1
  local: ManifestV1
  remote: ManifestV1
}

type Entry = { id: string; updated_at?: number }

/** Entries of one manifest, by id */
type Side = {
  /** Those in the trash included */
  items: Map<string, StoredBookmark>
  tags: Map<string, Tag>
  collections: Map<string, Collection>
}

/** Tags and collections that one side deleted */
type Deleted = { tags: Set<string>; collections: Set<string> }

const toMap = <T extends Entry>(list: T[] | undefined): Map<string, T> =>
  new Map((list ?? []).map((entry) => [entry.id, entry]))

const toSide = (manifest: ManifestV1): Side => ({
  // `tags` is required, but one entry without it must not block every save
  items: toMap(
    joinTrash(manifest).map((b) => (b.tags ? b : { ...b, tags: [] }))
  ),
  tags: toMap(manifest.tags),
  collections: toMap(manifest.collections)
})

const missingFrom = <T>(before: Map<string, T>, after: Map<string, T>) =>
  new Set([...before.keys()].filter((id) => !after.has(id)))

/** Forms write '' or false where older entries have no value at all */
const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === '' || value === false

function isSame(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value) => b.includes(value))
  }
  return a === b
}

const fieldsOf = (...entries: (Entry | undefined)[]) =>
  new Set(
    entries.flatMap((entry) => Object.keys(entry ?? {}))
  ) as Set<never>

/** Fields that change without the user editing the entry */
const NOT_AN_EDIT = ['order', 'updated_at', 'picture', 'deleted_at']

function isEdited<T extends Entry>(before: T, after: T): boolean {
  return [...fieldsOf(before, after)].some(
    (field) =>
      !NOT_AN_EDIT.includes(field) &&
      !isSame(before[field], after[field])
  )
}

/**
 * Give a bookmark back the tags and collection it only lost because one of
 * `deleted` was deleted
 */
function undoUnlink(
  item: StoredBookmark,
  before: StoredBookmark | undefined,
  deleted: Deleted
): StoredBookmark {
  if (!before) return item
  const lostTags = before.tags.filter(
    (id) => deleted.tags.has(id) && !item.tags.includes(id)
  )
  const lostCollection =
    !item.collectionId &&
    before.collectionId &&
    deleted.collections.has(before.collectionId)
  return {
    ...item,
    tags: [...item.tags, ...lostTags],
    ...(lostCollection ? { collectionId: before.collectionId } : {})
  }
}

/** The closest collection above that `has` accepts */
function getAncestor(
  parentId: string | undefined,
  before: Map<string, Collection>,
  has: (id: string) => boolean
): string | undefined {
  const seen = new Set<string>()
  while (parentId && !has(parentId)) {
    if (seen.has(parentId)) return undefined
    seen.add(parentId)
    parentId = before.get(parentId)?.parentId
  }
  return parentId || undefined
}

/**
 * Put collections back in the one they only left because it was deleted. What
 * does not survive the merge is left again by `repairParents`.
 */
function undoMoveUp(base: Side, side: Side): Side {
  const collections = new Map(
    [...side.collections].map(([id, collection]): [string, Collection] => {
      const parentId = base.collections.get(id)?.parentId
      if (
        !parentId ||
        side.collections.has(parentId) ||
        !base.collections.has(parentId)
      ) {
        return [id, collection]
      }
      const above = getAncestor(parentId, base.collections, (ancestor) =>
        side.collections.has(ancestor)
      )
      const onlyMovedUp = (collection.parentId || undefined) === above
      return [id, onlyMovedUp ? { ...collection, parentId } : collection]
    })
  )
  return { ...side, collections }
}

/** Ids of the tags and collections that `side` put something new in */
function newlyUsed(base: Side, side: Side): Set<string> {
  const used = new Set<string>()
  for (const item of side.items.values()) {
    if (item.deleted_at !== undefined) continue
    const before = base.items.get(item.id)
    for (const id of item.tags) if (!before?.tags.includes(id)) used.add(id)
    if (item.collectionId && item.collectionId !== before?.collectionId) {
      used.add(item.collectionId)
    }
  }
  for (const { id, parentId } of side.collections.values()) {
    if (parentId && parentId !== base.collections.get(id)?.parentId) {
      used.add(parentId)
    }
  }
  return used
}

function mergeTagIds(base: string[], local: string[], remote: string[]) {
  const removed = base.filter(
    (id) => !local.includes(id) || !remote.includes(id)
  )
  return [...new Set([...remote, ...local])].filter(
    (id) => !removed.includes(id)
  )
}

/** Merge two versions of one entry, field by field */
function mergeEntry<T extends Entry>(
  base: T | undefined,
  local: T,
  remote: T,
  onConflict: (field: string) => void
): T {
  const merged = { ...remote }
  const localIsNewer = (local.updated_at ?? 0) > (remote.updated_at ?? 0)

  for (const field of fieldsOf(base, local, remote)) {
    const [b, l, r]: unknown[] = [base?.[field], local[field], remote[field]]
    let value = r
    if (field === 'updated_at') {
      value = localIsNewer ? l : r
    } else if (field === 'tags') {
      value = mergeTagIds(
        (b as string[]) ?? [],
        (l as string[]) ?? [],
        (r as string[]) ?? []
      )
    } else if (isSame(l, r) || isSame(l, b)) {
      value = r
    } else if (isSame(r, b)) {
      value = l
    } else {
      onConflict(field)
      value = localIsNewer ? l : r
    }

    if (value === undefined) delete merged[field]
    else merged[field] = value as never
  }

  return merged
}

/**
 * Merge one list. Keeps the server's sequence, followed by what only this
 * device has.
 */
function mergeList<T extends Entry>(
  base: Map<string, T>,
  local: Map<string, T>,
  remote: Map<string, T>,
  survivesDeletion: (before: T, after: T, side: 'local' | 'remote') => boolean,
  onConflict: (id: string, field: string) => void
): Map<string, T> {
  const merged = new Map<string, T>()

  for (const id of new Set([...remote.keys(), ...local.keys()])) {
    const b = base.get(id)
    const l = local.get(id)
    const r = remote.get(id)

    if (l && r) {
      merged.set(id, mergeEntry(b, l, r, (field) => onConflict(id, field)))
      continue
    }
    const only = (l ?? r)!
    if (!b || survivesDeletion(b, only, l ? 'local' : 'remote')) {
      merged.set(id, only)
    }
  }

  return merged
}

/** Move collections up when their parent is gone, or to the top level in a loop */
function repairParents(
  collections: Map<string, Collection>,
  before: Map<string, Collection>
) {
  for (const { parentId, ...collection } of [...collections.values()]) {
    if (!parentId || collections.has(parentId)) continue
    const above = getAncestor(parentId, before, (id) => collections.has(id))
    collections.set(
      collection.id,
      above ? { ...collection, parentId: above } : collection
    )
  }
  for (const collection of collections.values()) {
    const seen = new Set([collection.id])
    let parentId = collection.parentId
    while (parentId && collections.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId)
      parentId = collections.get(parentId)?.parentId
    }
    if (parentId === collection.id) {
      const { parentId: _, ...topLevel } = collection
      collections.set(collection.id, topLevel)
    }
  }
}

/**
 * The server can go back in time, when a backup is restored. What it then lacks
 * was not deleted by anyone, and its older values are not edits. Put back what
 * this device knows to be newer, so that the result can be merged as usual.
 */
export function undoRollback(
  base: ManifestV1,
  remote: ManifestV1
): ManifestV1 {
  const timeOf = (entry: Entry & { deleted_at?: number }) =>
    Math.max(entry.updated_at ?? 0, entry.deleted_at ?? 0)
  const isInTrash = (entry: Entry) => 'deleted_at' in entry
  const restore = <T extends Entry>(known?: T[], found?: T[]): T[] => {
    const restored = toMap(found)
    for (const entry of known ?? []) {
      const other = restored.get(entry.id)
      if (
        !other ||
        timeOf(other) <= timeOf(entry) ||
        // Restoring a bookmark does not change its dates
        (isInTrash(other) && !isInTrash(entry))
      ) {
        restored.set(entry.id, entry)
      }
    }
    return [...restored.values()]
  }

  return {
    ...remote,
    ...splitTrash(restore(joinTrash(base), joinTrash(remote))),
    tags: restore(base.tags, remote.tags),
    collections: restore(base.collections, remote.collections)
  }
}

/**
 * Merge local and remote changes made since `base`. See the rules at the top
 * of this file. Inputs are not modified.
 */
export function threeWayMerge(input: ThreeWayMergeInput): ConflictResolution {
  const base = toSide(input.base)
  const sides = {
    local: undoMoveUp(base, toSide(input.local)),
    remote: undoMoveUp(base, toSide(input.remote))
  }
  const conflicts: string[] = []
  let bothReordered = false
  const conflictIn = (kind: string) => (id: string, field: string) => {
    conflicts.push(`${kind}:${id}.${field}`)
    if (field === 'order') bothReordered = true
  }

  const used = {
    local: newlyUsed(base, sides.local),
    remote: newlyUsed(base, sides.remote)
  }
  const editedOrUsed = (
    before: Entry,
    after: Entry,
    side: 'local' | 'remote'
  ) => isEdited(before, after) || used[side].has(after.id)

  const tags = mergeList(
    base.tags,
    sides.local.tags,
    sides.remote.tags,
    editedOrUsed,
    conflictIn('tag')
  )
  const collections = mergeList(
    base.collections,
    sides.local.collections,
    sides.remote.collections,
    editedOrUsed,
    conflictIn('collection')
  )
  repairParents(collections, base.collections)

  const deletedOn = (side: Side): Deleted => ({
    tags: missingFrom(base.tags, side.tags),
    collections: missingFrom(base.collections, side.collections)
  })
  const deleted = {
    local: deletedOn(sides.local),
    remote: deletedOn(sides.remote)
  }

  // Losing a tag or collection that was deleted is not a change to the bookmark:
  // it must not beat a move to another collection, and must not last if the tag or
  // collection survives. What does not survive is unlinked again below.
  const survivors = (name: 'local' | 'remote'): Deleted => ({
    tags: new Set([...deleted[name].tags].filter((id) => tags.has(id))),
    collections: new Set(
      [...deleted[name].collections].filter((id) => collections.has(id))
    )
  })
  const relinked = (name: 'local' | 'remote') =>
    new Map(
      [...sides[name].items].map(([id, item]) => [
        id,
        undoUnlink(
          item,
          base.items.get(id),
          // Nothing below unlinks the trash again: only what survives comes back
          item.deleted_at === undefined ? deleted[name] : survivors(name)
        )
      ])
    )
  const isItemEdited = (
    before: StoredBookmark,
    after: StoredBookmark,
    side: 'local' | 'remote'
  ) => isEdited(before, undoUnlink(after, before, deleted[side]))
  const items = mergeList(
    base.items,
    relinked('local'),
    relinked('remote'),
    (before, after, side) => {
      if (after.deleted_at !== undefined) return false
      const wasRestored = before.deleted_at !== undefined
      return wasRestored || isItemEdited(before, after, side)
    },
    conflictIn('item')
  )

  const removedTags = missingFrom(base.tags, tags)
  const removedCollections = missingFrom(base.collections, collections)
  const mergedItems = [...items.values()].map((item): StoredBookmark => {
    const [b, l, r] = [base, sides.local, sides.remote].map((side) =>
      side.items.get(item.id)
    )
    const deleted_at =
      l && r
        ? mergeDeletedAt(b, l, r, (side) =>
            isItemEdited(b!, side === 'local' ? l : r, side)
          )
        : item.deleted_at
    if (deleted_at !== undefined) return { ...item, deleted_at }
    const wasInTrash = [b, l, r].some((e) => e?.deleted_at !== undefined)

    const { collectionId, ...rest } = wasInTrash
      ? asLive(item, tags, collections)
      : item
    const linked =
      collectionId && !removedCollections.has(collectionId)
        ? { ...rest, collectionId }
        : rest
    return {
      ...linked,
      ...(bothReordered && r ? { order: r.order } : {}),
      tags: rest.tags.filter((id) => !removedTags.has(id))
    }
  })

  return {
    merged: {
      ...input.remote,
      ...splitTrash(mergedItems),
      tags: [...tags.values()],
      collections: [...collections.values()]
    },
    hasConflicts: conflicts.length > 0,
    conflicts
  }
}
