import type { Bookmark, Tag } from '@/lib/types'
import { getHostname } from '@/lib/utils'

/**
 * Create a memoized tag lookup map for O(1) tag name lookups
 * @param tags - Array of tags
 * @returns Map from tag ID to tag name
 */
export function createTagMap(tags: Tag[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const tag of tags) {
    map.set(tag.id, tag.name)
  }
  return map
}

/**
 * Get tag name by ID using a tag map for O(1) lookup
 * @param tagId - Tag ID to look up
 * @param tagMap - Map of tag ID to tag name
 * @returns Tag name or tag ID if not found
 */
export function getTagNameFromMap(
  tagId: string,
  tagMap: Map<string, string>
): string {
  return tagMap.get(tagId) || tagId
}

/**
 * Tokenize search query and filter bookmarks
 * Uses optimized tag lookup for better performance
 */
export function filterBookmarks(
  bookmarks: Bookmark[],
  tags: Tag[],
  query: string
): Bookmark[] {
  const searchTokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  if (searchTokens.length === 0) {
    return bookmarks
  }

  // Create tag map once for O(1) lookups
  const tagMap = createTagMap(tags)

  return bookmarks.filter((bookmark) => {
    const hostname = getHostname(bookmark.url).toLowerCase()
    const titleLower = bookmark.title.toLowerCase()
    const noteLower = (bookmark.note || '').toLowerCase()
    const descriptionLower = (bookmark.description || '').toLowerCase()

    // Use optimized tag lookup
    const tagNames = bookmark.tags
      .map((tagId) => getTagNameFromMap(tagId, tagMap).toLowerCase())
      .join(' ')

    const urlLower = bookmark.url.toLowerCase()

    // All tokens must match at least one field
    return searchTokens.every((token) => {
      return (
        titleLower.includes(token) ||
        hostname.includes(token) ||
        tagNames.includes(token) ||
        urlLower.includes(token) ||
        noteLower.includes(token) ||
        descriptionLower.includes(token)
      )
    })
  })
}

/**
 * Sequence of the library list: manual order first, then the bookmarks that
 * were never ordered, most recently updated first
 */
export function compareManualOrder(a: Bookmark, b: Bookmark): number {
  const orderA = a.order ?? Number.MAX_SAFE_INTEGER
  const orderB = b.order ?? Number.MAX_SAFE_INTEGER
  return orderA !== orderB ? orderA - orderB : b.updated_at - a.updated_at
}

/**
 * Apply a new sequence to some bookmarks without moving the others: the moved
 * ones swap places among the positions they already had in the full list.
 * Every bookmark is then numbered, so that no two share the same `order`.
 *
 * @param bookmarks - All bookmarks, including those a filter hides
 * @param orderedIds - The bookmarks shown in the list, in their new sequence
 */
export function applyManualOrder(
  bookmarks: Bookmark[],
  orderedIds: string[]
): Bookmark[] {
  const moved = new Set(orderedIds)
  const existing = new Set(bookmarks.map((b) => b.id))
  const queue = orderedIds.filter((id) => existing.has(id))

  const positions = new Map(
    [...bookmarks]
      .sort(compareManualOrder)
      .map((b, index) => [moved.has(b.id) ? queue.shift()! : b.id, index])
  )

  return bookmarks.map((b) => {
    const order = positions.get(b.id)
    return order === b.order ? b : { ...b, order }
  })
}

/**
 * Calculate the relative luminance of a color (WCAG formula)
 * @param hex - Hex color string (e.g., "#ff0000" or "ff0000")
 * @returns Relative luminance value between 0 and 1
 */
function getLuminance(hex: string): number {
  // Remove # if present
  const cleanHex = hex.replace('#', '')

  // Parse RGB values
  const r = parseInt(cleanHex.substring(0, 2), 16) / 255
  const g = parseInt(cleanHex.substring(2, 4), 16) / 255
  const b = parseInt(cleanHex.substring(4, 6), 16) / 255

  // Apply gamma correction
  const [rLinear, gLinear, bLinear] = [r, g, b].map((val) => {
    return val <= 0.03928 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4)
  })

  // Calculate relative luminance using WCAG formula
  return 0.2126 * rLinear + 0.7152 * gLinear + 0.0722 * bLinear
}

/**
 * Get the best text color (black or white) for a given background color
 * @param backgroundColor - Hex color string
 * @returns "#000000" for light backgrounds, "#ffffff" for dark backgrounds
 */
function getContrastTextColor(backgroundColor: string): string {
  const luminance = getLuminance(backgroundColor)
  // Use black text on light backgrounds (luminance > 0.5), white on dark
  return luminance > 0.5 ? '#000000' : '#ffffff'
}

export type TagColorInfo = {
  tagColor: string
  textColor: string
}

/**
 * Get tag color information including optimal text color for readability
 * @param tagId - Tag ID to look up
 * @param tags - Array of tags
 * @returns Object with tagColor and textColor, or null if tag not found or has no color
 */
export const getTagColor = (
  tagId: string,
  tags: Tag[]
): TagColorInfo | null => {
  const tag = tags.find((t: Tag) => t.id === tagId)
  if (!tag || !tag.color) return null

  const tagColor = tag.color
  const textColor = getContrastTextColor(tagColor)

  return {
    tagColor,
    textColor
  }
}
