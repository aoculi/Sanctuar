import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureAllTabs, fetchMetadata } from '@/lib/pageCapture'

const PAGE = 'https://private.example/page'
const image = (bytes: string, type = 'image/png') =>
  new Response(new Blob([bytes], { type }))

afterEach(() => vi.unstubAllGlobals())

describe('fetchMetadata icon', () => {
  const load = async (
    head: string,
    icon: () => Response = () => image('i')
  ) => {
    const fetch = vi.fn(async (url: string) =>
      url === PAGE
        ? new Response(`<head><title>T</title>${head}</head>`)
        : icon()
    )
    vi.stubGlobal('fetch', fetch)
    const result = await fetchMetadata(PAGE)
    return { result, urls: fetch.mock.calls.map(([url]) => url) }
  }

  it('does not guess an icon the page does not declare', async () => {
    const { result, urls } = await load('')
    expect(result).toMatchObject({ ok: true, favicon: '' })
    expect(urls).toEqual([PAGE])
  })

  it('returns the declared icon itself, not its address', async () => {
    const { result, urls } = await load('<link rel="icon" href="/i.png">')
    expect(result).toMatchObject({
      favicon: `data:image/png;base64,${btoa('i')}`
    })
    expect(urls).toEqual([PAGE, 'https://private.example/i.png'])
  })

  it.each([
    ['is missing', () => new Response('', { status: 404 })],
    ['is a page', () => image('<html>', 'text/html')],
    ['is huge', () => image('x'.repeat(1_000_001))],
    [
      'cannot be reached',
      () => {
        throw new TypeError('offline')
      }
    ]
  ])('goes on without an icon that %s', async (_name, icon) => {
    const { result } = await load('<link rel="icon" href="/i.png">', icon)
    expect(result).toMatchObject({ ok: true, title: 'T', favicon: '' })
  })
})

describe('captureAllTabs icon', () => {
  const capture = async (
    tabs: { url: string; favIconUrl?: string }[],
    runtime: object = {}
  ) => {
    vi.stubGlobal('chrome', {
      runtime,
      tabs: { query: async () => tabs.map((tab) => ({ title: 'T', ...tab })) }
    })
    return (await captureAllTabs()).map(({ picture }) => picture)
  }

  it('stores the image that Firefox gives, and no address', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const icon = 'data:image/png;base64,aQ=='
    expect(
      await capture([
        { url: PAGE, favIconUrl: icon },
        { url: PAGE, favIconUrl: 'https://private.example/i.png' },
        { url: PAGE }
      ])
    ).toEqual([icon, '', ''])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stores what Chrome remembers, without its globe, and contacts no site', async () => {
    const fetch = vi.fn(async (url: string) =>
      image(url.includes('known') ? 'icon' : 'globe')
    )
    vi.stubGlobal('fetch', fetch)
    const favIconUrl = 'https://private.example/i.png'
    expect(
      await capture(
        [
          { url: 'https://known.example/', favIconUrl },
          { url: 'https://other.example/', favIconUrl }
        ],
        {
          getManifest: () => ({ permissions: ['favicon'] }),
          getURL: (path: string) => `chrome-extension://id/${path}`
        }
      )
    ).toEqual([`data:image/png;base64,${btoa('icon')}`, ''])
    for (const [url] of fetch.mock.calls) {
      expect(url).toMatch(/^chrome-extension:\/\/id\/_favicon\/\?/)
    }
  })
})
