/**
 * The trash: deleted bookmarks, kept in the encrypted manifest for a while.
 *
 * It is a list of its own, not a mark on the bookmark, so whatever reads
 * `items` cannot show a deleted bookmark by mistake. Extensions from before the
 * trash drop the list when they load the manifest: saving from one empties the
 * trash, and leaves the bookmarks alone. A missing list and an empty one mean
 * the same.
 */
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem } from '@/lib/storage'
import type { Bookmark, ManifestV1, TrashedBookmark } from '@/lib/types'
import { getManifestSize, MANIFEST_MAX_SIZE, shrinkIcons } from '@/lib/vaultSize'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export const TRASH_DAYS = 30

/** Stands for the trash where the library expects the id of a collection */
export const TRASH_ID = 'trash'

/** A bookmark from either list: only those in the trash have `deleted_at` */
export type StoredBookmark = Bookmark & { deleted_at?: number }

function setTrash(
  manifest: ManifestV1,
  trash: TrashedBookmark[]
): ManifestV1 {
  const { trash: _, ...rest } = manifest
  return trash.length > 0 ? { ...rest, trash } : rest
}

/** The trash of a manifest that was just decrypted, without broken entries */
export function readTrash(
  value: unknown,
  items: Bookmark[]
): TrashedBookmark[] | undefined {
  if (!Array.isArray(value)) return undefined
  const live = new Set(items.map((item) => item.id))
  const trash = (value as Partial<TrashedBookmark>[]).filter(
    (entry) =>
      typeof entry?.id === 'string' &&
      !live.has(entry.id) &&
      Number.isFinite(entry.deleted_at)
  ) as TrashedBookmark[]
  return trash.length > 0 ? trash : undefined
}

// ---- Moving bookmarks in and out -------------------------------------------

export function moveToTrash(
  manifest: ManifestV1,
  ids: Iterable<string>,
  now: number
): ManifestV1 {
  const idSet = new Set(ids)
  const items = manifest.items ?? []
  const deleted = items.filter((item) => idSet.has(item.id))
  if (deleted.length === 0) return manifest
  return setTrash(
    { ...manifest, items: items.filter((item) => !idSet.has(item.id)) },
    [
      ...(manifest.trash ?? []).filter((entry) => !idSet.has(entry.id)),
      ...deleted.map((item) => ({ ...item, deleted_at: now }))
    ]
  )
}

/**
 * Put bookmarks back as they were, dates and manual order included, but without
 * the tags and the collection that were deleted meanwhile.
 *
 * @param bookmarks - Copies: undoing a delete works even if a full vault had no
 * room for them in the trash. What the trash has goes first, as it may be newer,
 * and one that is in the list again is left as it is.
 */
export function restoreBookmarks(
  manifest: ManifestV1,
  bookmarks: StoredBookmark[]
): ManifestV1 {
  const ids = new Set(bookmarks.map((bookmark) => bookmark.id))
  const live = new Set((manifest.items ?? []).map((item) => item.id))
  const inTrash = new Map((manifest.trash ?? []).map((e) => [e.id, e]))
  const tags = new Set((manifest.tags ?? []).map((tag) => tag.id))
  const collections = new Set((manifest.collections ?? []).map((c) => c.id))
  return setTrash(
    {
      ...manifest,
      items: [
        ...(manifest.items ?? []),
        ...bookmarks
          .filter((bookmark) => !live.has(bookmark.id))
          .map((bookmark) =>
            asLive(inTrash.get(bookmark.id) ?? bookmark, tags, collections)
          )
      ]
    },
    (manifest.trash ?? []).filter((entry) => !ids.has(entry.id))
  )
}

/** A bookmark without what only the trash has, and without broken links */
export function asLive(
  bookmark: StoredBookmark,
  tags: { has(id: string): boolean },
  collections: { has(id: string): boolean }
): Bookmark {
  const { deleted_at: _, collectionId, ...rest } = bookmark
  return {
    ...rest,
    ...(collectionId && collections.has(collectionId) ? { collectionId } : {}),
    tags: (bookmark.tags ?? []).filter((id) => tags.has(id))
  }
}

export function removeFromTrash(
  manifest: ManifestV1,
  ids: Iterable<string>
): ManifestV1 {
  const idSet = new Set(ids)
  return setTrash(
    manifest,
    (manifest.trash ?? []).filter((entry) => !idSet.has(entry.id))
  )
}

// ---- Time ------------------------------------------------------------------

/**
 * The server's time when it last renewed the session, give or take the hour a
 * session lasts. Without it, one device with a wrong clock could empty the
 * trash of all of them.
 */
async function getServerTime(): Promise<number | null> {
  const session = await getStorageItem<{ expiresAt?: number | null }>(
    STORAGE_KEYS.SESSION
  ).catch(() => null)
  return session?.expiresAt || null
}

/** When to say that something is deleted: not in the past, if the clock is late */
export async function getDeletionTime(): Promise<number> {
  const now = Date.now()
  const serverTime = (await getServerTime()) ?? now
  return serverTime - now > DAY_MS ? serverTime : now
}

/** The time to compare with for the clean-up: both clocks must agree */
export async function getCleanUpTime(): Promise<number> {
  return Math.min(Date.now(), (await getServerTime()) ?? Date.now())
}

/**
 * The time, or null if this device cannot be sure of it: its clock may be wrong,
 * or its session too old to tell
 */
async function getSureTime(): Promise<number | null> {
  const now = Date.now()
  const serverTime = await getServerTime()
  return serverTime && Math.abs(serverTime - now) <= 2 * HOUR_MS ? now : null
}

export const isExpired = (entry: TrashedBookmark, now: number) =>
  entry.deleted_at + TRASH_DAYS * DAY_MS <= now

/** Whole days before the bookmark is deleted for good, from 1 to TRASH_DAYS */
export function getDaysLeft(entry: TrashedBookmark, now: number): number {
  const left = Math.ceil((entry.deleted_at - now) / DAY_MS) + TRASH_DAYS
  return Math.min(TRASH_DAYS, Math.max(1, left))
}

// ---- Saving ----------------------------------------------------------------

/**
 * What to encrypt and save: small icons, and a trash without what has expired.
 * The trash only gets the room that the rest leaves, the last deleted first, so
 * that it never keeps anything else from being saved.
 *
 * Call it after a merge: clean-up is not a change that the user made.
 */
export async function prepareForSave(manifest: ManifestV1): Promise<ManifestV1> {
  if (!manifest.trash?.length) return shrinkIcons(manifest)

  const live = await shrinkIcons(setTrash(manifest, []))
  const now = await getCleanUpTime()
  const sureTime = await getSureTime()
  const current = manifest.trash
    .filter((entry) => !isExpired(entry, now))
    // Deleted in the future, on a device whose clock is ahead: it would stay for
    // as much longer. Only a device that is sure of the time corrects it: to one
    // whose clock is late, every date looks like the future.
    .map((entry) =>
      sureTime && entry.deleted_at > sureTime + DAY_MS
        ? { ...entry, deleted_at: sureTime }
        : entry
    )
  const { items } = await shrinkIcons({ version: 0, items: current })
  return setTrash(live, fitTrash(live, items as TrashedBookmark[]))
}

function fitTrash(
  live: ManifestV1,
  trash: TrashedBookmark[]
): TrashedBookmark[] {
  if (getManifestSize({ ...live, trash }) <= MANIFEST_MAX_SIZE) return trash

  const encoder = new TextEncoder()
  let room = MANIFEST_MAX_SIZE - getManifestSize({ ...live, trash: [] })
  const kept = new Set<string>()
  for (const entry of [...trash].sort((a, b) => b.deleted_at - a.deleted_at)) {
    // With the comma
    const size = encoder.encode(JSON.stringify(entry)).length + 1
    if (size > room) continue
    room -= size
    kept.add(entry.id)
  }
  return trash.filter((entry) => kept.has(entry.id))
}

// ---- Merging (see lib/conflictResolution) ----------------------------------

/** Both lists as one. A bookmark that is in both counts as not deleted. */
export function joinTrash(manifest: ManifestV1): StoredBookmark[] {
  const items = (manifest.items ?? []).map((item: StoredBookmark) => {
    if (item.deleted_at === undefined) return item
    const { deleted_at: _, ...live } = item
    return live
  })
  const live = new Set(items.map((item) => item.id))
  return [...items, ...(manifest.trash ?? []).filter((t) => !live.has(t.id))]
}

/** The opposite of joinTrash, for the `items` and `trash` of a manifest */
export function splitTrash(
  entries: StoredBookmark[]
): Pick<ManifestV1, 'items' | 'trash'> {
  const trash = entries.filter(
    (entry): entry is TrashedBookmark => entry.deleted_at !== undefined
  )
  return {
    items: entries.filter((entry) => entry.deleted_at === undefined),
    trash: trash.length > 0 ? trash : undefined
  }
}

/**
 * For a bookmark that both sides have: when it was deleted, or undefined if it
 * belongs in the list. See the rules in lib/conflictResolution.
 */
export function mergeDeletedAt(
  base: StoredBookmark | undefined,
  local: StoredBookmark,
  remote: StoredBookmark,
  isEdited: (side: 'local' | 'remote') => boolean
): number | undefined {
  const [b, l, r] = [base, local, remote].map((entry) => entry?.deleted_at)
  if (l !== undefined && r !== undefined) {
    if (l === b) return r
    if (r === b) return l
    return Math.max(l, r)
  }
  if (l === undefined && r === undefined) return undefined
  const wasRestored = !base || b !== undefined
  if (wasRestored || isEdited(l === undefined ? 'local' : 'remote')) {
    return undefined
  }
  return l ?? r
}
