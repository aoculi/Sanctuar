import { afterEach, describe, expect, it, vi } from 'vitest'

import { isAdaptiveIcon, isLargeIcon, shrinkIcon } from '@/lib/icons'

const png = (length: number) => 'data:image/png;base64,'.padEnd(length, 'A')

describe('isLargeIcon', () => {
  it.each([
    ['no icon', undefined, false],
    ['an empty icon', '', false],
    ['a short icon', png(1_000), false],
    ['a longer one', png(1_001), true],
    ['a remote icon', `https://a.example/${'x'.repeat(2_000)}`, false],
    ['a shrunk icon', 'data:image/webp;base64,'.padEnd(2_500, 'A'), false],
    ['a large WebP', 'data:image/webp;base64,'.padEnd(9_000, 'A'), true]
  ])('%s', (_, picture, expected) => {
    expect(isLargeIcon(picture)).toBe(expected)
  })
})

describe('isAdaptiveIcon', () => {
  const svg = '<svg><style>@media (prefers-color-scheme: dark){}</style></svg>'

  it('recognizes an SVG with dark mode colors, encoded either way', () => {
    expect(isAdaptiveIcon(`data:image/svg+xml;base64,${btoa(svg)}`)).toBe(true)
    expect(isAdaptiveIcon(`data:image/svg+xml,${encodeURIComponent(svg)}`)).toBe(
      true
    )
  })

  it('leaves out other icons, very large ones and invalid ones', () => {
    expect(isAdaptiveIcon(`data:image/svg+xml;base64,${btoa('<svg/>')}`)).toBe(
      false
    )
    expect(isAdaptiveIcon(png(2_000))).toBe(false)
    expect(isAdaptiveIcon('data:image/svg+xml;base64,%%%')).toBe(false)
    expect(
      isAdaptiveIcon(`data:image/svg+xml,${svg}${' '.repeat(8_000)}`)
    ).toBe(false)
  })
})

describe('shrinkIcon', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('returns null, and does not throw, when the icon cannot be read', async () => {
    vi.stubGlobal(
      'Image',
      class {
        decode = () => Promise.reject(new Error('EncodingError'))
      }
    )
    expect(await shrinkIcon(png(5_000))).toBeNull()
  })

  it('gives up on an icon that never finishes loading', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'Image',
      class {
        decode = () => new Promise(() => {})
      }
    )
    const result = shrinkIcon(png(5_000))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await result).toBeNull()
  })
})
