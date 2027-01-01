/**
 * Type definitions for the vault system
 */

/**
 * ManifestV1 - In-memory decrypted structure
 */
export interface ManifestV1 {
  version: number // mirrors server version
  items: Bookmark[] // editable list
  tags?: Tag[] // optional centralized tag list
  collections?: Collection[] // collections (direct bookmark associations)
  trash?: TrashedBookmark[] // deleted bookmarks, see lib/trash (absent when empty)
  chain_head?: string // reserved (ignore for now)
  /**
   * Set when version `from` was restored in place of `over`, which did not open:
   * what was saved between the two is not in here (see lib/lineage)
   */
  recovered?: { from: number; over: number }[]
}

/**
 * Bookmark
 */
export interface Bookmark {
  id: string // nanoid
  url: string
  title: string
  note: string
  description?: string // short page summary (meta/og description), max ~300 chars
  picture: string
  tags: string[] // tag ids
  collectionId?: string // optional collection id
  pinned?: boolean
  hidden?: boolean // whether bookmark is hidden (default: false)
  order?: number // manual sort order (lower = first)
  created_at: number // epoch ms
  updated_at: number // epoch ms
}

/**
 * Bookmark in the trash. Its tags and collection may be gone.
 */
export interface TrashedBookmark extends Bookmark {
  deleted_at: number // epoch ms
}

/**
 * Tag
 */
export interface Tag {
  id: string // nanoid
  name: string // display name
  color?: string // optional UI hint
  pinned?: boolean // whether tag is pinned (default: false)
  updated_at?: number // epoch ms of the last edit (absent if never edited)
}

/**
 * Collection - Folder that groups bookmarks by direct association
 */
export interface Collection {
  id: string // nanoid
  name: string // display name
  icon?: string // lucide icon name (e.g., 'Folder', 'Star', 'Briefcase')
  parentId?: string // for nesting (null = root level)
  order?: number // manual sort order (lower = first)
  created_at: number // epoch ms
  updated_at: number // epoch ms
}

/**
 * Crypto environment state
 */
export interface CryptoEnv {
  ready: boolean
  sodium: typeof import('libsodium-wrappers-sumo') | null
}
