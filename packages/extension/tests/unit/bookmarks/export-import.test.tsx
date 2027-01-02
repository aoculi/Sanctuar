import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  clear: vi.fn()
}))
const vault = vi.hoisted(() => ({ manifest: {} as ManifestV1 }))

vi.mock('@/components/hooks/providers/useToastProvider', () => ({
  useToast: () => toast
}))
vi.mock('@/components/hooks/providers/useManifestProvider', () => ({
  useManifest: () => ({
    manifest: vault.manifest,
    save: async (manifest: ManifestV1) => {
      vault.manifest = manifest
    },
    reload: async () => {}
  })
}))

import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useBookmarkImport } from '@/components/hooks/useBookmarkImport'
import { createBookmarkFile } from '@/lib/bookmarkExport'
import type { Bookmark, Collection, ManifestV1, Tag } from '@/lib/types'

const DAY = 24 * 60 * 60 * 1000

const makeBookmark = (data: Partial<Bookmark>): Bookmark => ({
  id: data.url ?? 'b',
  url: 'https://a.test/',
  title: 'A',
  note: '',
  picture: '',
  tags: [],
  created_at: DAY,
  updated_at: 2 * DAY,
  ...data
})
const makeCollection = (data: Partial<Collection>): Collection => ({
  id: data.name ?? 'c',
  name: 'C',
  created_at: DAY,
  updated_at: DAY,
  ...data
})
const makeTag = (name: string): Tag => ({ id: `t_${name}`, name })

const makeVault = (data: Partial<ManifestV1> = {}): ManifestV1 => ({
  version: 1,
  items: [],
  tags: [],
  collections: [],
  ...data
})

/** What a user sees of a vault, without the ids, which an import renews */
function contents({ items, tags = [], collections = [] }: ManifestV1) {
  const pathOf = (id?: string): string[] => {
    const collection = collections.find((c) => c.id === id)
    return collection ? [...pathOf(collection.parentId), collection.name] : []
  }
  return {
    bookmarks: items.map((b) => ({
      url: b.url,
      title: b.title,
      note: b.note,
      description: b.description ?? '',
      tags: b.tags.map((id) => tags.find((t) => t.id === id)?.name),
      collection: pathOf(b.collectionId),
      pinned: b.pinned ?? false,
      hidden: b.hidden ?? false,
      dates: [b.created_at, b.updated_at]
    })),
    tags: tags.map((t) => t.name).sort(),
    pinnedTags: tags.filter((t) => t.pinned).map((t) => t.name),
    collections: collections.map((c) => pathOf(c.id)).sort()
  }
}

async function exportVault(manifest: ManifestV1): Promise<string> {
  vault.manifest = manifest
  let file: Blob | undefined
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    file = blob as Blob
    return 'blob:x'
  })
  const { result } = renderHook(() => useBookmarkExport())
  await act(() => result.current.handleExport())
  return file!.text()
}

async function importInto(
  manifest: ManifestV1,
  html: string,
  options = { preserveFolderStructure: true, importDuplicates: false }
): Promise<ManifestV1> {
  vault.manifest = manifest
  const { result } = renderHook(() => useBookmarkImport(options))
  act(() => result.current.setImportFile(new File([html], 'bookmarks.html')))
  await act(() => result.current.handleImport())
  expect(toast.error).not.toHaveBeenCalled()
  return vault.manifest
}

const roundTrip = async (manifest: ManifestV1) =>
  importInto(makeVault(), await exportVault(manifest))

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('export, then import into a new account', () => {
  it('brings back every field', async () => {
    const before = makeVault({
      tags: [makeTag('reading'), { ...makeTag('Work'), pinned: true }],
      collections: [
        makeCollection({ name: 'Projects', order: 0 }),
        makeCollection({ name: 'Alpha', parentId: 'Projects', order: 0 }),
        makeCollection({ name: 'Empty', order: 1 }),
        makeCollection({ name: 'Inside', parentId: 'Empty', order: 0 })
      ],
      items: [
        makeBookmark({
          url: 'https://a.test/1',
          title: 'All fields',
          note: 'First line\n\n  Second line',
          description: 'What the page is about',
          tags: ['t_reading', 't_Work'],
          collectionId: 'Projects',
          pinned: true,
          hidden: true,
          created_at: 3 * DAY,
          updated_at: 9 * DAY
        }),
        makeBookmark({
          url: 'https://a.test/2',
          note: 'Only a note',
          collectionId: 'Alpha'
        }),
        makeBookmark({
          url: 'https://a.test/3',
          description: 'Only a description'
        }),
        makeBookmark({ url: 'https://a.test/4', tags: ['t_Work'], hidden: true }),
        makeBookmark({ url: 'https://a.test/5', title: 'None', pinned: true })
      ]
    })
    const after = await roundTrip(before)

    expect(contents(after)).toEqual(contents(before))
    // In the order of the user, empty ones included
    expect(
      after.collections?.filter((c) => !c.parentId).map((c) => c.name)
    ).toEqual(['Projects', 'Empty'])
  })

  it.each([
    `"quotes" and 'single'`,
    'a < b > c & d &amp; &lt;b&gt; &#10;',
    '</A></DT></DD></DL><DT><A HREF="https://evil.test">x</A>',
    '<script>alert(1)</script><!-- x -->',
    'comma, comma,and / slash \\',
    '["json", "array"]',
    'é 日本語 🦊 \u00a0 \u202e',
    'HREF="https://evil.test" TAGS="x"'
  ])('keeps %s in every field', async (text) => {
    const before = makeVault({
      tags: [{ ...makeTag(text), pinned: true }, makeTag('plain')],
      collections: [
        makeCollection({ id: 'c1', name: text }),
        makeCollection({ id: 'c2', name: text, parentId: 'c1' })
      ],
      items: [
        makeBookmark({
          url: 'https://a.test/?a=1&amp=2&q="x"&r=<y>',
          title: text,
          note: `${text}\n${text}`,
          // Repeated spaces are never stored in a description
          description: text.replace(/\s+/g, ' '),
          tags: [`t_${text}`, 't_plain'],
          collectionId: 'c2'
        }),
        makeBookmark({ url: 'https://a.test/next', collectionId: 'c1' })
      ].reverse()
    })
    expect(contents(await roundTrip(before))).toEqual(contents(before))
  })

  it('tells a "/" in a name from a collection in another', async () => {
    const before = makeVault({
      collections: [
        makeCollection({ name: 'a', order: 0 }),
        makeCollection({ name: 'b', parentId: 'a' }),
        makeCollection({ name: 'a/b', order: 1 })
      ],
      items: [
        makeBookmark({ url: 'https://a.test/1', collectionId: 'b' }),
        makeBookmark({ url: 'https://a.test/2', collectionId: 'a/b' })
      ]
    })
    expect(contents(await roundTrip(before))).toEqual(contents(before))
  })

  it('tells a collection named "Uncategorized" from no collection', async () => {
    const before = makeVault({
      collections: [makeCollection({ name: 'Uncategorized' })],
      items: [
        makeBookmark({ url: 'https://a.test/1', collectionId: 'Uncategorized' }),
        makeBookmark({ url: 'https://a.test/2' })
      ]
    })
    expect(contents(await roundTrip(before))).toEqual(contents(before))
  })

  it('keeps the collection of each copy of an address', async () => {
    const before = makeVault({
      collections: [
        makeCollection({ name: 'One', order: 0 }),
        makeCollection({ name: 'Two', order: 1 })
      ],
      items: [
        makeBookmark({ id: 'b1', note: 'one', collectionId: 'One' }),
        makeBookmark({ id: 'b2', note: 'two', collectionId: 'Two' })
      ]
    })
    const after = await importInto(makeVault(), await exportVault(before), {
      preserveFolderStructure: true,
      importDuplicates: true
    })
    expect(contents(after)).toEqual(contents(before))
  })

  it('keeps a bookmark that has more tags than a form accepts', async () => {
    const tags = Array.from({ length: 20 }, (_, i) => makeTag(`tag ${i}`))
    const before = makeVault({
      tags,
      items: [makeBookmark({ tags: tags.map((t) => t.id) })]
    })
    expect(contents(await roundTrip(before))).toEqual(contents(before))
  })

  it('keeps a collection whose parent is gone', async () => {
    const after = await roundTrip(
      makeVault({
        collections: [makeCollection({ name: 'Left', parentId: 'gone' })],
        items: [makeBookmark({ collectionId: 'Left' })]
      })
    )
    expect(contents(after).bookmarks[0].collection).toEqual(['Left'])
  })
})

describe('addresses that are not on the web', () => {
  const OLD = [
    makeBookmark({ url: 'file:///home/sam/notes.html', title: 'Notes' }),
    makeBookmark({ url: 'about:config', title: 'Config' })
  ]

  it('come back from an export, as they may have been saved before', async () => {
    const before = makeVault({ items: OLD })
    expect(contents(await roundTrip(before))).toEqual(contents(before))
  })

  it('are left out of other files, and the message says so', async () => {
    const links = ['https://a.test/', ...OLD.map((b) => b.url)]
      .map((url) => `<DT><A HREF="${url}">x</A>`)
      .join('')
    const { items } = await importInto(
      makeVault(),
      `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>${links}</DL>`
    )
    expect(items.map((b) => b.url)).toEqual(['https://a.test/'])
    expect(toast.success).toHaveBeenLastCalledWith(
      expect.stringContaining('Skipped 2 links to something that is not a web'),
      expect.anything()
    )
  })
})

describe('import into a vault that has tags', () => {
  it('uses them, and adds none for skipped duplicates', async () => {
    const html = await exportVault(
      makeVault({
        tags: [makeTag('reading'), makeTag('unused')],
        collections: [makeCollection({ name: 'Work' })],
        items: [
          makeBookmark({
            url: 'https://a.test/new',
            tags: ['t_reading'],
            collectionId: 'Work'
          }),
          makeBookmark({ url: 'https://a.test/old', tags: ['t_unused'] })
        ]
      })
    )
    const after = await importInto(
      makeVault({
        tags: [makeTag('Reading'), makeTag('work')],
        items: [makeBookmark({ url: 'https://a.test/old' })]
      }),
      html
    )
    expect(after.tags?.map((t) => t.name)).toEqual(['Reading', 'work'])
    // Not "work": the file says which tags a bookmark has
    expect(contents(after).bookmarks[1].tags).toEqual(['Reading'])
  })
})

describe('files from elsewhere', () => {
  it('imports an export of an earlier version as before', async () => {
    const html = [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
      '<TITLE>Bookmarks</TITLE>',
      '<H1>Bookmarks</H1>',
      '<DL><p>',
      '<DT><H3 ADD_DATE="86400">Work</H3>',
      '<DL><p>',
      '<DT><A HREF="https://a.test/?a=1&amp;b=2" ADD_DATE="86400" LAST_MODIFIED="86400">A &amp; B</A></DT>',
      '<DT><H3 ADD_DATE="86400">Nested</H3>',
      '<DL><p>',
      '<DT><A HREF="https://b.test/" ADD_DATE="86400" LAST_MODIFIED="86400">B</A></DT>',
      '</DL><p>',
      '</DT>',
      '</DL><p>',
      '</DT>',
      '<DT><H3 ADD_DATE="86400">Empty</H3>',
      '<DL><p>',
      '</DL><p>',
      '</DT>',
      '<DT><H3 ADD_DATE="86400">Uncategorized</H3>',
      '<DL><p>',
      '<DT><A HREF="https://c.test/" ADD_DATE="86400" LAST_MODIFIED="86400">C</A></DT>',
      '</DL><p>',
      '</DT>',
      '</DL><p>'
    ].join('\n')
    const after = await importInto(makeVault({ tags: [makeTag('work')] }), html)

    const none = {
      note: '',
      description: '',
      pinned: false,
      hidden: false,
      dates: [DAY, DAY]
    }
    expect(contents(after)).toEqual({
      bookmarks: [
        {
          ...none,
          url: 'https://a.test/?a=1&b=2',
          title: 'A & B',
          tags: ['work'],
          collection: ['Work']
        },
        {
          ...none,
          url: 'https://b.test/',
          title: 'B',
          tags: ['work'],
          collection: ['Work', 'Nested']
        },
        {
          ...none,
          url: 'https://c.test/',
          title: 'C',
          tags: [],
          collection: ['Uncategorized']
        }
      ],
      tags: ['work'],
      pinnedTags: [],
      collections: [['Uncategorized'], ['Work'], ['Work', 'Nested']]
    })
  })

  it('reads the tags and descriptions of a Firefox file', async () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks Menu</H1>

<DL><p>
    <DT><A HREF="https://a.test/" ADD_DATE="86400" TAGS="one, two,,ONE">A</A>
    <DD>About A &amp; more
    <DT><A HREF="https://b.test/">B</A>
</DL>`
    expect(contents(await importInto(makeVault(), html)).bookmarks).toMatchObject([
      {
        url: 'https://a.test/',
        title: 'A',
        note: 'About A & more',
        description: '',
        tags: ['one', 'two'],
        collection: []
      },
      {
        url: 'https://b.test/',
        title: 'B',
        note: '',
        description: '',
        tags: [],
        collection: []
      }
    ])
  })
})

describe('dates of a file', () => {
  const NOW = 100 * DAY
  const link = (attributes: string) =>
    `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
<DT><A HREF="https://a.test/" ${attributes}>A</A>
</DL>`

  it.each([
    ['both', 'ADD_DATE="86400" LAST_MODIFIED="172800"', [DAY, 2 * DAY]],
    ['only the first', 'ADD_DATE="86400"', [DAY, DAY]],
    ['none', '', [NOW, NOW]],
    ['zero or no number', 'ADD_DATE="0" LAST_MODIFIED="x"', [NOW, NOW]],
    [
      'the future',
      'ADD_DATE="86400" LAST_MODIFIED="99999999999"',
      [DAY, DAY]
    ],
    [
      'a change before the creation',
      'ADD_DATE="172800" LAST_MODIFIED="86400"',
      [2 * DAY, 2 * DAY]
    ]
  ])('%s', async (_, attributes, dates) => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const after = await importInto(makeVault(), link(attributes))
    expect(contents(after).bookmarks[0].dates).toEqual(dates)
  })
})

describe('the file in browsers', () => {
  const html = createBookmarkFile({
    bookmarks: [
      makeBookmark({
        url: 'https://a.test/"x"',
        title: 'Two\n  lines > "one"',
        note: 'Line\n</DL>\n<DT><A HREF="https://evil.test">x</A>',
        description: 'a\n</A>"',
        tags: ['t_x, y', 't_z']
      })
    ],
    collections: [],
    tags: [makeTag('x, y'), makeTag('z')]
  })

  it('has each bookmark on one line, as Chrome reads it', () => {
    const lines = html.split('\n').filter((line) => line.startsWith('<DT><A'))
    expect(lines).toHaveLength(1)
    // Chrome takes the title from the last ">" before the first "</A>"
    const beforeEnd = lines[0].slice(0, lines[0].indexOf('</A>'))
    expect(beforeEnd.slice(beforeEnd.lastIndexOf('>') + 1)).toBe(
      'Two lines &gt; &quot;one&quot;'
    )
    expect(lines[0]).toContain('HREF="https://a.test/&quot;x&quot;"')
    // The only line that closes a folder is ours
    expect(html.match(/^<\/DL>/gm)).toHaveLength(1)
  })

  it('has tags that Firefox splits at commas', () => {
    expect(html).toContain(' TAGS="x y,z"')
  })
})
