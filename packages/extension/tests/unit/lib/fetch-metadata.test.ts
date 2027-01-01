import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchMetadata } from '@/lib/pageCapture'

describe('fetchMetadata icon', () => {
  afterEach(() => vi.unstubAllGlobals())

  const load = (head: string) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(`<head><title>T</title>${head}</head>`))
    )
    return fetchMetadata('https://private.example/page')
  }

  it('does not guess an icon the page does not declare', async () => {
    expect(await load('')).toMatchObject({ ok: true, favicon: '' })
  })

  it('keeps the declared icon', async () => {
    expect(await load('<link rel="icon" href="/i.png">')).toMatchObject({
      favicon: 'https://private.example/i.png'
    })
  })
})
