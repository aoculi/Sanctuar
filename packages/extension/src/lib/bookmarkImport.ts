import { EXPORT_ATTRIBUTES, EXPORT_GENERATOR } from './bookmarkExport'
import type { Bookmark, Collection, Tag } from './types'
import { generateId } from './utils'
import {
  isBookmarklet,
  isValidUrl,
  isWebUrl,
  normalizeDescription
} from './validation'

export type BrowserType = 'chrome' | 'firefox' | 'safari' | 'auto'

export interface ParsedBookmark {
  url: string
  title: string
  folderPath: string[]
  addDate?: number
  lastModified?: number
  note?: string
  description?: string
  /** Names, not ids */
  tags?: string[]
  pinned?: boolean
  hidden?: boolean
}

export interface ImportResult {
  bookmarks: ParsedBookmark[]
  folders: string[]
  /**
   * Set if Sanctuar wrote the file: the paths of all its folders, in order.
   * They were collections, so the empty ones come back too.
   */
  collectionPaths?: string[][]
  /** Names of the tags that were pinned */
  pinnedTags?: string[]
  errors: string[]
  /** `javascript:` links left out of `bookmarks` */
  bookmarkletCount: number
  /** Other links left out, as they are not to a page on the web */
  notWebCount: number
}

function detectBrowserType(filename: string, content: string): BrowserType {
  const lowerFilename = filename.toLowerCase()
  const trimmed = content.trim()

  if (lowerFilename.includes('chrome') || lowerFilename.includes('bookmarks')) {
    return 'chrome'
  }
  if (lowerFilename.includes('firefox') || lowerFilename.includes('places')) {
    return 'firefox'
  }
  if (lowerFilename.includes('safari')) {
    return 'safari'
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const data = JSON.parse(trimmed)
      if (data.version && data.roots) {
        return 'chrome'
      }
    } catch {}
  }

  if (content.includes('NETSCAPE-Bookmark-file-1')) {
    if (content.includes('HREF=')) {
      if (
        content.includes('Personal Toolbar') ||
        content.includes('Bookmarks Toolbar')
      ) {
        return 'chrome'
      }
      if (
        content.includes('Mozilla Firefox') ||
        content.includes('places.sqlite')
      ) {
        return 'firefox'
      }
      if (content.includes('Safari') || content.includes('WebKit')) {
        return 'safari'
      }
    }
  }

  return 'auto'
}

interface ChromeBookmarkNode {
  type: 'url' | 'folder'
  name: string
  url?: string
  date_added?: string
  date_modified?: string
  children?: ChromeBookmarkNode[]
}

interface ChromeBookmarkRoot {
  version: number
  roots: {
    bookmark_bar?: ChromeBookmarkNode
    other?: ChromeBookmarkNode
    synced?: ChromeBookmarkNode
  }
}

interface FirefoxBookmarkNode {
  guid: string
  title: string
  typeCode: number
  type: string
  uri?: string
  dateAdded?: number
  lastModified?: number
  children?: FirefoxBookmarkNode[]
  root?: string
  index?: number
  iconUri?: string
}

function chromeTimestampToMs(timestamp: string): number {
  const chromeEpoch = Date.UTC(1601, 0, 1)
  const microseconds = parseInt(timestamp, 10)
  return chromeEpoch + Math.floor(microseconds / 1000)
}

function firefoxTimestampToMs(timestamp: number): number {
  return Math.floor(timestamp / 1000)
}

interface BookmarkCollector {
  bookmarks: ParsedBookmark[]
  folders: Set<string>
  errors: string[]
  bookmarkletCount: number
  notWebCount: number
  /**
   * Sanctuar wrote the file. It may have addresses that earlier versions took,
   * and an export must bring back all that was saved.
   */
  isSanctuarFile: boolean
}

function createCollector(): BookmarkCollector {
  return {
    bookmarks: [],
    folders: new Set<string>(),
    errors: [],
    bookmarkletCount: 0,
    notWebCount: 0,
    isSanctuarFile: false
  }
}

function addBookmark(
  collector: BookmarkCollector,
  url: string,
  title: string,
  folderPath: string[],
  addDate?: number,
  lastModified?: number,
  details: Pick<
    ParsedBookmark,
    'note' | 'description' | 'tags' | 'pinned' | 'hidden'
  > = {}
): void {
  if (!url) {
    collector.errors.push(`Bookmark missing URL: ${title || 'Unknown'}`)
    return
  }

  if (isBookmarklet(url)) {
    collector.bookmarkletCount++
    return
  }

  if (!isValidUrl(url)) {
    collector.errors.push(`Invalid URL: ${url} (${title || 'Unknown'})`)
    return
  }

  if (!isWebUrl(url) && !collector.isSanctuarFile) {
    collector.notWebCount++
    return
  }

  folderPath.forEach((folder) => {
    if (folder) collector.folders.add(folder)
  })

  collector.bookmarks.push({
    url,
    title: title || 'Untitled',
    folderPath: [...folderPath].filter(Boolean),
    addDate,
    lastModified,
    ...details
  })
}

function toImportResult(collector: BookmarkCollector): ImportResult {
  return {
    bookmarks: collector.bookmarks,
    folders: Array.from(collector.folders).sort(),
    errors: collector.errors,
    bookmarkletCount: collector.bookmarkletCount,
    notWebCount: collector.notWebCount
  }
}

function parseChromeJsonBookmarkFile(content: string): ImportResult {
  const collector = createCollector()

  try {
    const data: ChromeBookmarkRoot = JSON.parse(content)

    if (!data.roots) {
      collector.errors.push(
        'Invalid Chrome bookmark JSON format: missing roots'
      )
      return toImportResult(collector)
    }

    function traverseNode(
      node: ChromeBookmarkNode,
      folderPath: string[] = []
    ): void {
      if (!node.type) return

      if (node.type === 'url') {
        addBookmark(
          collector,
          node.url!,
          node.name,
          folderPath,
          node.date_added ? chromeTimestampToMs(node.date_added) : undefined,
          node.date_modified
            ? chromeTimestampToMs(node.date_modified)
            : undefined
        )
      } else if (node.type === 'folder') {
        const folderName = node.name || 'Untitled Folder'
        const newPath = [...folderPath, folderName]
        collector.folders.add(folderName)

        if (node.children?.length) {
          node.children.forEach((child) => traverseNode(child, newPath))
        }
      }
    }

    const roots = [data.roots.bookmark_bar, data.roots.other, data.roots.synced]
    roots.forEach((root) => {
      if (root) traverseNode(root, [])
    })
  } catch (error) {
    collector.errors.push(
      `Failed to parse JSON: ${error instanceof Error ? error.message : 'Unknown error'}`
    )
  }

  return toImportResult(collector)
}

function parseFirefoxJsonBookmarkFile(content: string): ImportResult {
  const collector = createCollector()

  try {
    const data: FirefoxBookmarkNode = JSON.parse(content)

    if (data.guid !== 'root________') {
      collector.errors.push(
        'Invalid Firefox bookmark JSON format: missing root'
      )
      return toImportResult(collector)
    }

    function traverseNode(
      node: FirefoxBookmarkNode,
      folderPath: string[] = []
    ): void {
      if (node.typeCode === 1) {
        addBookmark(
          collector,
          node.uri!,
          node.title,
          folderPath,
          node.dateAdded ? firefoxTimestampToMs(node.dateAdded) : undefined,
          node.lastModified
            ? firefoxTimestampToMs(node.lastModified)
            : undefined
        )
      } else if (node.typeCode === 2) {
        const folderName = node.title || 'Untitled Folder'
        if (folderName) {
          const newPath = [...folderPath, folderName]
          collector.folders.add(folderName)

          if (node.children?.length) {
            node.children.forEach((child) => traverseNode(child, newPath))
          }
        } else if (node.children?.length) {
          node.children.forEach((child) => traverseNode(child, folderPath))
        }
      }
    }

    if (data.children?.length) {
      data.children.forEach((child) => traverseNode(child, []))
    }
  } catch (error) {
    collector.errors.push(
      `Failed to parse JSON: ${error instanceof Error ? error.message : 'Unknown error'}`
    )
  }

  return toImportResult(collector)
}

/** The names in a JSON attribute, or null if it is not there or not valid */
function readJsonNames(
  element: Element | null,
  attribute: string
): string[] | null {
  try {
    const names: unknown = JSON.parse(element?.getAttribute(attribute) ?? '')
    return Array.isArray(names)
      ? names.filter((name) => typeof name === 'string')
      : null
  } catch {
    return null
  }
}

/** The tag names of a link, from a file of Sanctuar, Firefox or others */
function readTagNames(link: Element): string[] {
  const names =
    readJsonNames(link, EXPORT_ATTRIBUTES.tagsJson) ??
    (link.getAttribute(EXPORT_ATTRIBUTES.tags) ?? '').split(',')
  return names.map((name) => name.trim()).filter(Boolean)
}

/** The text of the <DD> that may follow the <DT> of a link */
function readNote(link: Element): string {
  const next = link.closest('DT')?.nextElementSibling
  return next?.tagName === 'DD' ? (next.textContent ?? '').trim() : ''
}

function parseHtmlBookmarkFile(content: string): ImportResult {
  const collector = createCollector()

  if (!content.includes('NETSCAPE-Bookmark-file-1')) {
    collector.errors.push(
      'Invalid bookmark file format. Expected Netscape Bookmark File Format.'
    )
    return toImportResult(collector)
  }

  const parser = new DOMParser()
  const doc = parser.parseFromString(content, 'text/html')
  const generator = doc.querySelector('META[NAME="generator"]')
  collector.isSanctuarFile =
    generator?.getAttribute('CONTENT') === EXPORT_GENERATOR

  function getFolderPath(linkElement: Element): string[] {
    const path: string[] = []
    let bookmarkDl: Element | null = linkElement

    while (bookmarkDl && bookmarkDl.tagName !== 'DL') {
      bookmarkDl = bookmarkDl.parentElement
    }

    if (!bookmarkDl) return path

    let currentDl: Element | null = bookmarkDl

    while (currentDl) {
      let dt: Element | null = currentDl.parentElement
      while (dt && dt.tagName !== 'DT') {
        dt = dt.parentElement
      }

      if (!dt) break

      const h3 = dt.querySelector('H3')
      if (
        h3?.textContent?.trim() &&
        !h3.hasAttribute(EXPORT_ATTRIBUTES.noCollection)
      ) {
        path.unshift(h3.textContent.trim())
      }

      let parentDl: Element | null = dt.parentElement
      while (parentDl && parentDl.tagName !== 'DL') {
        parentDl = parentDl.parentElement
      }

      if (!parentDl) break

      currentDl = parentDl
    }

    return path
  }

  const links = doc.querySelectorAll('A[HREF]')

  links.forEach((link) => {
    try {
      const href = link.getAttribute('HREF')
      const title = link.textContent?.trim() || 'Untitled'

      const addDate = link.getAttribute('ADD_DATE')
      const lastModified = link.getAttribute('LAST_MODIFIED')

      addBookmark(
        collector,
        href ?? '',
        title,
        getFolderPath(link),
        addDate ? parseInt(addDate, 10) * 1000 : undefined,
        lastModified ? parseInt(lastModified, 10) * 1000 : undefined,
        {
          note: readNote(link),
          description: normalizeDescription(
            link.getAttribute(EXPORT_ATTRIBUTES.description)
          ),
          tags: readTagNames(link),
          pinned: link.hasAttribute(EXPORT_ATTRIBUTES.pinned),
          hidden: link.hasAttribute(EXPORT_ATTRIBUTES.hidden)
        }
      )
    } catch (error) {
      collector.errors.push(
        `Error parsing bookmark: ${error instanceof Error ? error.message : 'Unknown error'}`
      )
    }
  })

  const folderHeaders = doc.querySelectorAll('H3')
  folderHeaders.forEach((h3) => {
    const folderName = h3.textContent?.trim()
    if (folderName) {
      collector.folders.add(folderName)
    }
  })

  const result = toImportResult(collector)
  if (collector.isSanctuarFile) {
    result.collectionPaths = Array.from(folderHeaders)
      .filter((h3) => !h3.hasAttribute(EXPORT_ATTRIBUTES.noCollection))
      .map((h3) => [...getFolderPath(h3), h3.textContent?.trim() ?? ''])
      .filter((path) => path.every(Boolean))
    result.pinnedTags =
      readJsonNames(doc.querySelector('H1'), EXPORT_ATTRIBUTES.pinnedTags) ?? []
  }
  return result
}

type FileFormat = 'html' | 'json' | 'unknown'
type JsonFormat = 'chrome' | 'firefox' | 'unknown'

function detectFileFormat(content: string): FileFormat {
  const trimmed = content.trim()

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed)
      return 'json'
    } catch {}
  }

  if (
    trimmed.includes('NETSCAPE-Bookmark-file-1') ||
    trimmed.includes('<HTML>') ||
    trimmed.includes('<html>')
  ) {
    return 'html'
  }

  return 'unknown'
}

function detectJsonFormat(content: string): JsonFormat {
  try {
    const parsed = JSON.parse(content)

    if (parsed.guid === 'root________' && parsed.root === 'placesRoot') {
      return 'firefox'
    }

    if (parsed.version && parsed.roots) {
      return 'chrome'
    }
  } catch {}

  return 'unknown'
}

interface FolderNode {
  name: string
  fullPath: string[]
  children: Map<string, FolderNode>
}

/** The key of a folder in `pathToIdMap`. Names may contain any character. */
export function getFolderKey(folderPath: string[]): string {
  return JSON.stringify(folderPath.map((name) => name.toLowerCase()))
}

function buildFolderTree(folderPaths: string[][]): FolderNode {
  const root: FolderNode = { name: '', fullPath: [], children: new Map() }

  for (const folderPath of folderPaths) {
    let current = root
    const pathSoFar: string[] = []

    for (const folder of folderPath) {
      pathSoFar.push(folder)
      const key = folder.toLowerCase()

      if (!current.children.has(key)) {
        current.children.set(key, {
          name: folder,
          fullPath: [...pathSoFar],
          children: new Map()
        })
      }
      current = current.children.get(key)!
    }
  }

  return root
}

function generateCollectionsFromTree(
  node: FolderNode,
  parentCollectionId: string | undefined,
  startOrder: number,
  existingCollections: Collection[],
  pathToIdMap: Map<string, string>
): { collections: Collection[]; pathToIdMap: Map<string, string> } {
  const collections: Collection[] = []
  let childOrder = startOrder

  for (const child of node.children.values()) {
    // Check if collection already exists (by name and parent)
    const existing = existingCollections.find(
      (c) =>
        c.name.toLowerCase() === child.name.toLowerCase() &&
        c.parentId === parentCollectionId
    )

    let collectionId: string
    if (existing) {
      // Reuse existing collection
      collectionId = existing.id
    } else {
      // Create new collection
      collectionId = generateId()
      const now = Date.now()
      collections.push({
        id: collectionId,
        name: child.name,
        parentId: parentCollectionId,
        order: childOrder,
        created_at: now,
        updated_at: now
      })
    }
    childOrder++

    // Map the full path to this collection's ID
    pathToIdMap.set(getFolderKey(child.fullPath), collectionId)

    // Recursively process children
    const result = generateCollectionsFromTree(
      child,
      collectionId,
      0,
      existingCollections,
      pathToIdMap
    )
    collections.push(...result.collections)
  }

  return { collections, pathToIdMap }
}

export interface ImportedBookmark {
  /** Without its tags, which may not exist yet: see `tagNames` */
  bookmark: Omit<Bookmark, 'id' | 'created_at' | 'updated_at'>
  folderPath: string[]
  tagNames: string[]
  createdAt: number
  updatedAt: number
}

/**
 * A date from the file. One in the future is wrong, and as `updated_at` it
 * would win over every later edit when two devices changed the bookmark.
 */
function readDate(date: number | undefined, now: number): number | undefined {
  return date && date > 0 && date <= now ? date : undefined
}

function convertToBookmark(parsed: ParsedBookmark): ImportedBookmark {
  const now = Date.now()
  const createdAt = readDate(parsed.addDate, now) ?? now
  return {
    bookmark: {
      url: parsed.url,
      title: parsed.title,
      note: parsed.note ?? '',
      ...(parsed.description ? { description: parsed.description } : {}),
      picture: '',
      tags: [],
      ...(parsed.pinned ? { pinned: true } : {}),
      ...(parsed.hidden ? { hidden: true } : {})
    },
    folderPath: parsed.folderPath,
    tagNames: parsed.tags ?? [],
    createdAt,
    updatedAt: Math.max(createdAt, readDate(parsed.lastModified, now) ?? 0)
  }
}

export function createCollectionsFromTree(
  folderTree: FolderNode,
  existingCollections: Collection[]
): { collections: Collection[]; pathToIdMap: Map<string, string> } {
  const pathToIdMap = new Map<string, string>()
  const result = generateCollectionsFromTree(
    folderTree,
    undefined,
    existingCollections.length,
    existingCollections,
    pathToIdMap
  )
  return result
}

export { type FolderNode }

export interface ProcessBookmarkImportOptions {
  file: File
}

export interface ProcessBookmarkImportResult {
  bookmarksWithPaths: ImportedBookmark[]
  folderTree: FolderNode
  /** Sanctuar wrote the file, so it says itself which tags a bookmark has */
  isSanctuarFile: boolean
  /** Names of the tags to pin if the import creates them */
  pinnedTags: string[]
  errors: string[]
  browserType: BrowserType
  /** `javascript:` links left out of the import */
  bookmarkletCount: number
  /** Other links left out, as they are not to a page on the web */
  notWebCount: number
}

const emptyFolderTree: FolderNode = {
  name: '',
  fullPath: [],
  children: new Map()
}

export async function processBookmarkImport(
  options: ProcessBookmarkImportOptions
): Promise<ProcessBookmarkImportResult> {
  const { file } = options
  const errors: string[] = []

  try {
    const content = await file.text()
    const format = detectFileFormat(content)

    if (format === 'unknown') {
      errors.push('Unknown file format. Expected HTML or JSON bookmark file.')
      return {
        bookmarksWithPaths: [],
        folderTree: emptyFolderTree,
        isSanctuarFile: false,
        pinnedTags: [],
        errors,
        browserType: 'auto',
        bookmarkletCount: 0,
        notWebCount: 0
      }
    }

    const browserType = detectBrowserType(file.name, content)
    let parseResult: ImportResult

    if (format === 'json') {
      const jsonFormat = detectJsonFormat(content)
      if (jsonFormat === 'firefox') {
        parseResult = parseFirefoxJsonBookmarkFile(content)
      } else if (jsonFormat === 'chrome') {
        parseResult = parseChromeJsonBookmarkFile(content)
      } else {
        errors.push(
          'Unsupported JSON bookmark format. Only Chrome and Firefox JSON formats are supported.'
        )
        return {
          bookmarksWithPaths: [],
          folderTree: emptyFolderTree,
          isSanctuarFile: false,
          pinnedTags: [],
          errors,
          browserType: 'auto',
          bookmarkletCount: 0,
          notWebCount: 0
        }
      }
    } else {
      parseResult = parseHtmlBookmarkFile(content)
    }

    if (parseResult.errors.length > 0 && parseResult.bookmarks.length === 0) {
      errors.push('Failed to parse bookmark file. No bookmarks were extracted.')
    }

    if (parseResult.errors.length > 0) {
      errors.push(...parseResult.errors)
    }

    if (parseResult.bookmarks.length === 0) {
      errors.push('No bookmarks found in the file')
    }

    return {
      bookmarksWithPaths: parseResult.bookmarks.map(convertToBookmark),
      folderTree: buildFolderTree([
        ...(parseResult.collectionPaths ?? []),
        ...parseResult.bookmarks.map((b) => b.folderPath)
      ]),
      isSanctuarFile: parseResult.collectionPaths !== undefined,
      pinnedTags: parseResult.pinnedTags ?? [],
      errors,
      browserType,
      bookmarkletCount: parseResult.bookmarkletCount,
      notWebCount: parseResult.notWebCount
    }
  } catch (error) {
    errors.push(
      `Failed to process file: ${error instanceof Error ? error.message : 'Unknown error'}`
    )
    return {
      bookmarksWithPaths: [],
      folderTree: emptyFolderTree,
      isSanctuarFile: false,
      pinnedTags: [],
      errors,
      browserType: 'auto',
      bookmarkletCount: 0,
      notWebCount: 0
    }
  }
}

export interface PrepareBookmarksForImportOptions {
  bookmarksWithPaths: ImportedBookmark[]
  /** Also give bookmarks the existing tags that have the name of a folder */
  tagByFolder: boolean
  pinnedTags: string[]
  importDuplicates: boolean
  tags: Tag[]
  existingBookmarks: Bookmark[]
}

export interface PrepareBookmarksForImportResult {
  /** With their tags */
  bookmarksToImport: ImportedBookmark[]
  /** Tags of these bookmarks that are not in the vault yet */
  newTags: Tag[]
  duplicatesCount: number
  totalBookmarks: number
}

export function prepareBookmarksForImport(
  options: PrepareBookmarksForImportOptions
): PrepareBookmarksForImportResult {
  const {
    bookmarksWithPaths,
    tagByFolder,
    pinnedTags,
    importDuplicates,
    tags,
    existingBookmarks
  } = options

  let remaining = bookmarksWithPaths
  if (!importDuplicates) {
    const existingUrls = new Set(
      existingBookmarks.map((b) => b.url.trim().toLowerCase())
    )
    remaining = bookmarksWithPaths.filter(({ bookmark }) => {
      const normalizedUrl = bookmark.url.trim().toLowerCase()
      if (existingUrls.has(normalizedUrl)) return false
      existingUrls.add(normalizedUrl)
      return true
    })
  }

  const existingTagIds = new Map(
    tags.map((tag) => [tag.name.toLowerCase(), tag.id])
  )
  const pinnedNames = new Set(
    pinnedTags.map((name) => name.trim().toLowerCase())
  )
  const newTags = new Map<string, Tag>()
  const getTagId = (name: string): string => {
    const key = name.toLowerCase()
    const existingId = existingTagIds.get(key) ?? newTags.get(key)?.id
    if (existingId) return existingId
    const tag: Tag = { id: generateId(), name, pinned: pinnedNames.has(key) }
    newTags.set(key, tag)
    return tag.id
  }

  const bookmarksToImport = remaining.map((imported) => {
    const tagIds = new Set(imported.tagNames.map(getTagId))
    if (tagByFolder) {
      imported.folderPath.forEach((folder) => {
        const tagId = existingTagIds.get(folder.toLowerCase())
        if (tagId) tagIds.add(tagId)
      })
    }
    return {
      ...imported,
      bookmark: { ...imported.bookmark, tags: Array.from(tagIds) }
    }
  })

  return {
    bookmarksToImport,
    newTags: Array.from(newTags.values()),
    duplicatesCount: bookmarksWithPaths.length - remaining.length,
    totalBookmarks: bookmarksWithPaths.length
  }
}
