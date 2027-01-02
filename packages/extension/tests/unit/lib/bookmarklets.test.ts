import { describe, expect, it } from 'vitest'

import { processBookmarkImport } from '@/lib/bookmarkImport'
import {
  BOOKMARKLET_ERROR,
  isBookmarklet,
  isWebUrl,
  NOT_WEB_ERROR,
  validateBookmarkInput,
  validateBookmarkUrl
} from '@/lib/validation'

const BOOKMARKLET = 'javascript:alert(1)'

describe('bookmarklets', () => {
  it('recognizes them whatever the case or spaces', () => {
    expect(isBookmarklet(' JavaScript:void 0')).toBe(true)
    expect(isBookmarklet('https://a.test/javascript:')).toBe(false)
  })

  it('refuses a new one with an explanation', () => {
    expect(validateBookmarkUrl(BOOKMARKLET)).toBe(BOOKMARKLET_ERROR)
    expect(validateBookmarkUrl(BOOKMARKLET, 'https://a.test')).toBe(
      BOOKMARKLET_ERROR
    )
  })

  it('lets an existing one be edited as long as its URL stays', () => {
    const data = {
      url: BOOKMARKLET,
      title: 'Renamed',
      note: '',
      picture: '',
      tags: []
    }
    expect(validateBookmarkInput(data, BOOKMARKLET)).toBeNull()
    expect(validateBookmarkInput({ ...data, title: '' }, BOOKMARKLET)).toBe(
      'Title is required'
    )
  })

})

describe('other addresses', () => {
  it.each(['https://a.test', 'HTTP://a.test', ' http://localhost:3000 '])(
    'accepts %s',
    (url) => expect(validateBookmarkUrl(url)).toBeNull()
  )

  it.each([
    'file:///tmp/a',
    'data:text/html,<script>alert(1)</script>',
    'about:config',
    'blob:https://a.test/1',
    'view-source:https://a.test',
    'chrome://settings',
    'mailto:a@a.test'
  ])('refuses %s, unless the bookmark already has it', (url) => {
    expect(isWebUrl(url)).toBe(false)
    expect(validateBookmarkUrl(url)).toBe(NOT_WEB_ERROR)
    expect(validateBookmarkUrl(url, 'https://a.test')).toBe(NOT_WEB_ERROR)
    expect(validateBookmarkUrl(url, url)).toBeNull()
  })
})

describe('processBookmarkImport', () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
    <DL><p>
      <DT><A HREF="https://a.test">A</A>
      <DT><A HREF="javascript:alert(1)">Bookmarklet</A>
      <DT><A HREF="nonsense">Broken</A>
      <DT><A HREF="file:///tmp/a">File</A>
      <DT><A HREF="about:config">About</A>
      <DT><A HREF="https://b.test">B</A>
    </DL>`

  it('leaves out what is not a web page, counts it, and keeps the rest', async () => {
    const result = await processBookmarkImport({
      file: new File([html], 'bookmarks.html')
    })
    expect(result.bookmarksWithPaths.map((b) => b.bookmark.url)).toEqual([
      'https://a.test',
      'https://b.test'
    ])
    expect(result.bookmarkletCount).toBe(1)
    expect(result.notWebCount).toBe(2)
  })
})
