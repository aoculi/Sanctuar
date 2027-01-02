/**
 * Validation constants and functions
 */
export const MAX_TAGS_PER_ITEM = 15
export const MAX_TAG_NAME_LENGTH = 32
export const MAX_COLLECTION_NAME_LENGTH = 50
export const MAX_DESCRIPTION_LENGTH = 300
export const MANIFEST_SIZE_WARNING_THRESHOLD = 4 * 1024 * 1024 // 4MB (warn before 5MB limit)

const ALLOWED_PROTOCOLS = ['http:', 'https:', 'file:', 'data:', 'about:']

export const BOOKMARKLET_ERROR =
  "Bookmarklets (javascript: links) can't be saved, because browsers don't let Sanctuar run them"

/**
 * True for a `javascript:` URL. New ones are refused (they can't run from an
 * extension page), but vaults may still hold some from earlier versions.
 */
export function isBookmarklet(url: string): boolean {
  try {
    return new URL(url.trim()).protocol === 'javascript:'
  } catch {
    return false
  }
}

/**
 * True for a page on the web. Nothing else is opened from here: `javascript:`
 * and `data:` could run something, and browsers refuse the rest.
 */
export function isWebUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url.trim()).protocol)
  } catch {
    return false
  }
}

/**
 * URL validation - allows http, https and other common bookmark protocols
 */
export function isValidUrl(url: string): boolean {
  try {
    return ALLOWED_PROTOCOLS.includes(new URL(url).protocol)
  } catch {
    // If URL parsing fails, it's not a valid URL
    return false
  }
}

/**
 * Error message for a bookmark URL, or null when it can be saved.
 * `savedUrl` is the URL the bookmark already has: leaving it unchanged is
 * always fine, so an old bookmarklet can still be renamed or tagged.
 */
export function validateBookmarkUrl(
  url: string,
  savedUrl?: string
): string | null {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) return 'URL is required'
  if (savedUrl !== undefined && trimmedUrl === savedUrl.trim()) return null
  if (isBookmarklet(trimmedUrl)) return BOOKMARKLET_ERROR
  if (!isValidUrl(trimmedUrl)) {
    return 'Please enter a valid URL, such as https://example.com'
  }
  return null
}

/**
 * Whether an API URL would send the password and session over the network
 * unencrypted: plain HTTP to anything but this machine
 */
export function isInsecureApiUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return false
  }
  const { protocol, hostname } = parsed
  const isLocal =
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname) ||
    hostname === '[::1]'
  return protocol === 'http:' && !isLocal
}

/**
 * Bookmark input validation
 * @param savedUrl - Current URL when editing an existing bookmark
 */
export function validateBookmarkInput(
  data: {
    url: string
    title: string
    note: string
    picture: string
    tags: string[]
  },
  savedUrl?: string
): string | null {
  const urlError = validateBookmarkUrl(data.url, savedUrl)
  if (urlError) return urlError

  if (!data.title.trim()) {
    return 'Title is required'
  }

  if (data.tags.length > MAX_TAGS_PER_ITEM) {
    return `Maximum ${MAX_TAGS_PER_ITEM} tags per bookmark`
  }

  return null
}

/**
 * Tag name validation
 */
export function validateTagName(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) {
    return 'Tag name is required'
  }
  if (trimmed.length > MAX_TAG_NAME_LENGTH) {
    return `Tag name cannot exceed ${MAX_TAG_NAME_LENGTH} characters`
  }
  return null
}

/**
 * Collection name validation
 */
export function validateCollectionName(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) {
    return 'Collection name is required'
  }
  if (trimmed.length > MAX_COLLECTION_NAME_LENGTH) {
    return `Collection name cannot exceed ${MAX_COLLECTION_NAME_LENGTH} characters`
  }
  return null
}

/**
 * Clean up a page description for storage: collapse whitespace and cut it
 * to MAX_DESCRIPTION_LENGTH characters (with an ellipsis when cut).
 */
export function normalizeDescription(value: string | null | undefined): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text
  return text.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd() + '…'
}
