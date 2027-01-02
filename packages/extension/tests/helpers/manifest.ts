import type { Bookmark, Collection, ManifestV1, Tag } from '@/lib/types'

/** Timestamp every base fixture was last edited at; edits use later values */
export const T0 = 1_000

export function bookmark(
  id: string,
  overrides: Partial<Bookmark> = {}
): Bookmark {
  return {
    id,
    url: `https://${id.replace(/\s/g, '-')}.example`,
    title: id,
    note: '',
    picture: '',
    tags: [],
    created_at: T0,
    updated_at: T0,
    ...overrides
  }
}

export function tag(id: string, overrides: Partial<Tag> = {}): Tag {
  return { id, name: id, pinned: false, ...overrides }
}

export function collection(
  id: string,
  overrides: Partial<Collection> = {}
): Collection {
  return { id, name: id, created_at: T0, updated_at: T0, ...overrides }
}

export function manifest(overrides: Partial<ManifestV1> = {}): ManifestV1 {
  return { version: 1, items: [], tags: [], collections: [], ...overrides }
}
