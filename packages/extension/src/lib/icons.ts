/**
 * Bookmark icons. Firefox hands over a tab's icon as a data: URL at its
 * original size, with no limit, and every icon counts towards the size of the
 * vault. They are shown at 16 to 20 pixels, so a 32 pixel copy is enough.
 */

const ICON_SIZE = 32

/** Shorter icons are stored as they are (length of the data: URL) */
const MAX_ICON_LENGTH = 1_000

/** No 32 pixel WebP is longer than this, not even random noise */
const MAX_SHRUNK_LENGTH = 3_000

/** Above this, an icon that follows the dark mode is shrunk like the others */
const MAX_ADAPTIVE_LENGTH = 8_000

const DECODE_TIMEOUT_MS = 1_000

/** Whether an icon takes more room than it should */
export function isLargeIcon(picture: string | undefined): picture is string {
  if (!picture || picture.length <= MAX_ICON_LENGTH) return false
  if (!/^data:/i.test(picture)) return false
  const isShrunk =
    picture.startsWith('data:image/webp') && picture.length <= MAX_SHRUNK_LENGTH
  return !isShrunk
}

/**
 * Whether an icon is an SVG with other colors in dark mode. A copy would keep
 * the colors of the moment, and may be invisible in the other mode.
 */
export function isAdaptiveIcon(picture: string): boolean {
  if (picture.length > MAX_ADAPTIVE_LENGTH) return false
  const svg = /^data:image\/svg\+xml([^,]*),(.*)$/is.exec(picture)
  if (!svg) return false
  try {
    const source = /;base64/i.test(svg[1]) ? atob(svg[2]) : svg[2]
    return source.includes('prefers-color-scheme')
  } catch {
    return false
  }
}

/**
 * Firefox distorts an SVG without its own size when it is drawn on a canvas
 */
async function withExplicitSize(svgUrl: string): Promise<string> {
  const source = await (await fetch(svgUrl)).text()
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const svg = doc.documentElement
  if (!svg.getAttribute('viewBox')) return svgUrl
  svg.setAttribute('width', String(ICON_SIZE))
  svg.setAttribute('height', String(ICON_SIZE))
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(new XMLSerializer().serializeToString(doc))
  )
}

async function drawSmall(picture: string): Promise<string | null> {
  const image = new Image()
  image.src = /^data:image\/svg/i.test(picture)
    ? await withExplicitSize(picture)
    : picture
  await image.decode()

  const scale = ICON_SIZE / Math.max(image.naturalWidth, image.naturalHeight)
  const width = image.naturalWidth * scale
  const height = image.naturalHeight * scale

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = ICON_SIZE
  const context = canvas.getContext('2d')
  if (!context || !(width > 0 && height > 0)) return null
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    image,
    (ICON_SIZE - width) / 2,
    (ICON_SIZE - height) / 2,
    width,
    height
  )
  // A PNG in browsers that cannot write WebP
  return canvas.toDataURL('image/webp', 0.8)
}

/**
 * A small copy of an icon. Never throws.
 * @returns The icon itself if a copy would not be shorter, or null if the
 * browser cannot read it
 */
export async function shrinkIcon(picture: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const small = await Promise.race([
      drawSmall(picture),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), DECODE_TIMEOUT_MS)
      })
    ])
    if (!small?.startsWith('data:image/')) return null
    return small.length < picture.length ? small : picture
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
