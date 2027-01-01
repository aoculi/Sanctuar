// What the list of active sessions shows about a device
import type { Context } from 'hono'

export interface Device {
  browser: string | null
  os: string | null
}

// The first match wins: most browsers also name the ones they are based on, and
// Android also says Linux
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(A|iOS)?\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\bVivaldi\//, 'Vivaldi'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/.*\bSafari\//, 'Safari']
]
const SYSTEMS: [RegExp, string][] = [
  [/\bAndroid\b/, 'Android'],
  [/\b(iPhone|iPad)\b/, 'iOS'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b/, 'macOS'],
  [/\bLinux\b/, 'Linux']
]

const firstMatch = (names: [RegExp, string][], userAgent: string) =>
  names.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null

/**
 * Reduce the User-Agent header to a browser and a system name from the lists
 * above. These two words are all that is stored: not the header, its version
 * numbers, or the IP address.
 */
export function describeDevice(c: Context): Device {
  const userAgent = (c.req.header('User-Agent') ?? '').slice(0, 1024)
  return {
    browser: firstMatch(BROWSERS, userAgent),
    os: firstMatch(SYSTEMS, userAgent)
  }
}
