import { sortByOrder } from '@/lib/collectionUtils'
import { threeWayMerge } from '@/lib/conflictResolution'
import { moveToTrash } from '@/lib/trash'
import type { Collection, ManifestV1 } from '@/lib/types'

export type CollectionDelete = {
  /** Ready to save in one go */
  manifest: ManifestV1
  trashedCount: number
  /** Everything it changed, before and after: what undoing it needs */
  before: ManifestV1
  after: ManifestV1
}

/**
 * Delete a collection. The ones in it take its place, one level up, with their
 * bookmarks. Its own bookmarks stay without a collection, except `trashIds`.
 *
 * Nothing here sets updated_at: a bookmark or collection that only lost its
 * place was not edited, and must not win over a change made on another device
 * (see lib/conflictResolution).
 *
 * @param trashIds - Those the user knows about. Others are always kept
 */
export function planCollectionDelete(
  manifest: ManifestV1,
  id: string,
  trashIds: ReadonlySet<string>,
  now: number
): CollectionDelete {
  const deleted = manifest.collections?.find((c) => c.id === id)
  if (!deleted) throw new Error('Collection not found')

  const isInside = new Set(
    manifest.items.filter((b) => b.collectionId === id).map((b) => b.id)
  )
  const toTrash = [...isInside].filter((itemId) => trashIds.has(itemId))
  const trashed = moveToTrash(manifest, toTrash, now)
  const next: ManifestV1 = {
    ...trashed,
    items: trashed.items.map((item) => {
      if (!isInside.has(item.id)) return item
      const { collectionId: _, ...rest } = item
      return rest
    }),
    collections: moveChildrenUp(manifest.collections!, deleted)
  }

  const previous = new Map(manifest.collections!.map((c) => [c.id, c]))
  const touched = new Set([
    id,
    ...next
      .collections!.filter((c) => c !== previous.get(c.id))
      .map((c) => c.id)
  ])
  const only = ({ version, items, trash, collections }: ManifestV1) => ({
    version,
    items: items.filter((b) => isInside.has(b.id)),
    trash: trash?.filter((b) => isInside.has(b.id)),
    collections: collections?.filter((c) => touched.has(c.id))
  })
  return {
    manifest: next,
    trashedCount: toTrash.length,
    before: only(manifest),
    after: only(next)
  }
}

function moveChildrenUp(
  collections: Collection[],
  deleted: Collection
): Collection[] {
  const inside = (parentId: string | undefined) =>
    sortByOrder(
      collections.filter((c) => (c.parentId || undefined) === parentId)
    )
  const children = inside(deleted.id)
  const rest = collections.filter((c) => c.id !== deleted.id)
  if (children.length === 0) return rest

  const order = new Map(
    inside(deleted.parentId || undefined)
      .flatMap((c) => (c.id === deleted.id ? children : [c]))
      .map((c, i) => [c.id, i])
  )
  return rest.map((c) => {
    const position = order.get(c.id)
    if (position === undefined) return c
    if (c.parentId !== deleted.id) {
      return c.order === position ? c : { ...c, order: position }
    }
    const { parentId: _, ...moved } = { ...c, order: position }
    return deleted.parentId ? { ...moved, parentId: deleted.parentId } : moved
  })
}

/**
 * Undo it in what the vault has become since. Only what the delete changed is
 * changed back, and not what was changed again after it.
 */
export function undoCollectionDelete(
  current: ManifestV1,
  deleted: Pick<CollectionDelete, 'before' | 'after'>
): ManifestV1 {
  // Putting something back in the collection is an edit to the merge, which would
  // bring back what was deleted since: leave that out
  const items = new Set(current.items.map((b) => b.id))
  const collections = new Map(current.collections?.map((c) => [c.id, c]))
  const goneSince = new Set([
    ...deleted.after.items.map((b) => b.id).filter((id) => !items.has(id)),
    ...deleted.after
      .collections!.map((c) => c.id)
      .filter((id) => !collections.has(id))
  ])
  const only = (side: ManifestV1): ManifestV1 => ({
    ...side,
    items: side.items.filter((b) => !goneSince.has(b.id)),
    collections: side.collections!.filter((c) => !goneSince.has(c.id))
  })
  const after = only(deleted.after)
  return threeWayMerge({
    base: {
      ...after,
      collections: after.collections!.map((c) => {
        // Moved by the user, or only because the one around it was deleted too?
        const now = collections.get(c.id)!
        return now.updated_at === c.updated_at
          ? { ...c, parentId: now.parentId }
          : c
      })
    },
    local: only(deleted.before),
    remote: current
  }).merged
}
