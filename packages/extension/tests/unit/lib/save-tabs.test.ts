import { describe, expect, it } from 'vitest'

import {
  describeSaveTabsResult,
  planSaveTabs,
  toLocalDateString
} from '@/lib/saveTabs'

import { bookmark, manifest, tag } from '../../helpers/manifest'

const draft = (url: string, title = url) => ({
  url,
  title,
  note: '',
  picture: '',
  tags: []
})
const now = new Date(2027, 0, 5, 0, 30)

describe('toLocalDateString', () => {
  it('uses the local day, also just after midnight', () => {
    expect(toLocalDateString(new Date(2027, 0, 5, 0, 30))).toBe('2027-01-05')
    expect(toLocalDateString(new Date(2027, 10, 30, 23, 59))).toBe('2027-11-30')
  })
})

describe('planSaveTabs', () => {
  it('adds the tag and every new tab in one manifest', () => {
    const base = manifest({ items: [bookmark('old')] })
    const plan = planSaveTabs(
      base,
      [draft('https://a.test'), draft('https://b.test')],
      now
    )

    expect(plan.savedCount).toBe(2)
    expect(plan.manifest!.tags).toHaveLength(1)
    const [dateTag] = plan.manifest!.tags!
    expect(dateTag.name).toBe('2027-01-05')
    expect(plan.manifest!.items.map((b) => [b.url, b.tags])).toEqual([
      ['https://old.example', []],
      ['https://a.test', [dateTag.id]],
      ['https://b.test', [dateTag.id]]
    ])
    // The current manifest is the base of the next merge: it must not change
    expect(base).toEqual(manifest({ items: [bookmark('old')] }))
  })

  it('reuses the tag of the day', () => {
    const plan = planSaveTabs(
      manifest({ tags: [tag('t', { name: '2027-01-05' })] }),
      [draft('https://a.test')],
      now
    )
    expect(plan.manifest!.tags).toHaveLength(1)
    expect(plan.manifest!.items[0].tags).toEqual(['t'])
  })

  it('skips pages already saved, hidden ones included, and repeated tabs', () => {
    const plan = planSaveTabs(
      manifest({
        items: [bookmark('x', { url: 'https://www.a.test/', hidden: true })]
      }),
      [
        draft('http://a.test/?utm_source=mail'),
        draft('https://b.test/page'),
        draft('https://b.test/page#section')
      ],
      now
    )
    expect(plan).toMatchObject({ savedCount: 1, duplicateCount: 2 })
    expect(describeSaveTabsResult(plan)).toBe(
      'Saved 1 tab with tag "2027-01-05". Skipped: 2 already saved'
    )
  })

  it('saves nothing, not even the tag, when there is no new tab', () => {
    const plan = planSaveTabs(
      manifest({ items: [bookmark('x', { url: 'https://a.test' })] }),
      [draft('https://a.test'), draft('ftp://files.test')],
      now
    )
    expect(plan).toMatchObject({
      manifest: null,
      duplicateCount: 1,
      invalidCount: 1
    })
    expect(describeSaveTabsResult(plan)).toBe(
      "No new tabs to save (1 already saved, 1 can't be bookmarked)"
    )
  })
})
