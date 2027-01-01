import type { Bookmark, Collection, Tag } from './types'

/** What users are told before they rely on the file */
export const EXPORT_CONTENTS =
  'The file has titles, addresses, notes, descriptions, tags, collections, pins and dates. Hidden bookmarks are in it too. It leaves out the rest, such as icons, tag colors, unused tags and the trash. It is not encrypted.'

/** In a <META NAME="generator">: tells the import that Sanctuar wrote the file */
export const EXPORT_GENERATOR = 'Sanctuar'

/**
 * The Netscape bookmark format, which every browser imports. What is not
 * part of it goes where browsers skip it (see `createBookmarkFile`).
 */
export const EXPORT_ATTRIBUTES = {
  /** Comma-separated names, as Firefox writes them */
  tags: 'TAGS',
  /** JSON array of names, only if one has a comma: `TAGS` cannot hold it */
  tagsJson: 'TAGS_JSON',
  description: 'DESCRIPTION',
  pinned: 'IS_PINNED',
  /** Not `HIDDEN`, which hides the link when the file is opened as a page */
  hidden: 'IS_HIDDEN',
  /** On the <H1>: JSON array of the names of the pinned tags */
  pinnedTags: 'PINNED_TAGS',
  /** On the folder of the bookmarks that are in no collection */
  noCollection: 'NO_COLLECTION'
} as const

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Chrome reads line by line: a tag must not be cut by a line break */
function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;')
}

/** For titles and names. Chrome would show `&#10;` as it is written. */
function escapeLine(text: string): string {
  return escapeHtml(text.replace(/\s*[\r\n]\s*/g, ' '))
}

const toSeconds = (ms: number) => Math.floor(ms / 1000)

function formatTags(names: string[]): string {
  if (names.length === 0) return ''
  const { tags, tagsJson } = EXPORT_ATTRIBUTES
  const list = names.map((name) => name.replace(/\s*,\s*/g, ' ')).join(',')
  const attribute = ` ${tags}="${escapeAttribute(list)}"`
  return names.some((name) => name.includes(','))
    ? `${attribute} ${tagsJson}="${escapeAttribute(JSON.stringify(names))}"`
    : attribute
}

function formatBookmark(
  bookmark: Bookmark,
  tagNames: Map<string, string>
): string {
  const addDate = toSeconds(bookmark.created_at || Date.now())
  const lastModified = bookmark.updated_at
    ? toSeconds(bookmark.updated_at)
    : addDate
  const names = (bookmark.tags ?? []).flatMap((id) => tagNames.get(id) ?? [])
  const description = bookmark.description
    ? ` ${EXPORT_ATTRIBUTES.description}="${escapeAttribute(bookmark.description)}"`
    : ''
  const marks =
    (bookmark.pinned ? ` ${EXPORT_ATTRIBUTES.pinned}="true"` : '') +
    (bookmark.hidden ? ` ${EXPORT_ATTRIBUTES.hidden}="true"` : '')

  const link = `<DT><A HREF="${escapeAttribute(bookmark.url)}" ADD_DATE="${addDate}" LAST_MODIFIED="${lastModified}"${formatTags(names)}${description}${marks}>${escapeLine(bookmark.title)}</A></DT>`
  return bookmark.note ? `${link}\n<DD>${escapeHtml(bookmark.note)}</DD>` : link
}

function formatFolder(
  name: string,
  createdAt: number,
  content: string[],
  attribute = ''
): string[] {
  return [
    `<DT><H3 ADD_DATE="${toSeconds(createdAt)}"${attribute}>${escapeLine(name)}</H3>`,
    '<DL><p>',
    ...content,
    '</DL><p>',
    '</DT>'
  ]
}

function groupByParent(
  collections: Collection[]
): Map<string | undefined, Collection[]> {
  const ids = new Set(collections.map((c) => c.id))
  const byParent = new Map<string | undefined, Collection[]>()
  for (const collection of collections) {
    const { parentId } = collection
    // One whose parent is gone goes to the top rather than out of the file
    const key = parentId && ids.has(parentId) ? parentId : undefined
    byParent.set(key, [...(byParent.get(key) ?? []), collection])
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => {
      const orderA = a.order ?? Number.MAX_SAFE_INTEGER
      const orderB = b.order ?? Number.MAX_SAFE_INTEGER
      return orderA !== orderB ? orderA - orderB : a.name.localeCompare(b.name)
    })
  }
  return byParent
}

/**
 * Write bookmarks to a file that browsers import, and that
 * `processBookmarkImport` reads back with what browsers have no place for.
 *
 * The note goes in the <DD> that may follow a bookmark, since it can have
 * several lines. Browsers skip it, and the attributes they do not know.
 */
export function createBookmarkFile({
  bookmarks,
  collections,
  tags
}: {
  bookmarks: Bookmark[]
  /** Empty for a file without folders */
  collections: Collection[]
  tags: Tag[]
}): string {
  const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]))
  const byParent = groupByParent(collections)
  const exportedIds = new Set<string>()

  const formatCollection = (collection: Collection): string[] => {
    const own = bookmarks.filter((b) => b.collectionId === collection.id)
    own.forEach((b) => exportedIds.add(b.id))
    return formatFolder(collection.name, collection.created_at || Date.now(), [
      ...own.map((b) => formatBookmark(b, tagNames)),
      ...(byParent.get(collection.id) ?? []).flatMap(formatCollection)
    ])
  }

  const content = (byParent.get(undefined) ?? []).flatMap(formatCollection)
  const others = bookmarks
    .filter((b) => !exportedIds.has(b.id))
    .map((b) => formatBookmark(b, tagNames))
  if (collections.length === 0) {
    content.push(...others)
  } else if (others.length > 0) {
    content.push(
      ...formatFolder(
        'Uncategorized',
        Date.now(),
        others,
        ` ${EXPORT_ATTRIBUTES.noCollection}="true"`
      )
    )
  }

  const pinnedTags = tags.filter((tag) => tag.pinned).map((tag) => tag.name)
  const pinnedAttribute =
    pinnedTags.length > 0
      ? ` ${EXPORT_ATTRIBUTES.pinnedTags}="${escapeAttribute(JSON.stringify(pinnedTags))}"`
      : ''

  return [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    `<META NAME="generator" CONTENT="${EXPORT_GENERATOR}">`,
    '<TITLE>Bookmarks</TITLE>',
    `<H1${pinnedAttribute}>Bookmarks</H1>`,
    '<DL><p>',
    ...content,
    '</DL><p>'
  ].join('\n')
}
