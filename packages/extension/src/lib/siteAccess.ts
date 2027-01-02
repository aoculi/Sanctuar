/**
 * Reading a page that is not open in front of the user, to refresh a bookmark, is
 * the only thing that needs access to websites. The browser asks for it the first
 * time. The API does not need it: it allows extensions itself (CORS).
 */

declare const browser: typeof chrome | undefined

/**
 * All sites and not only the one of the bookmark: pages redirect, and their icons
 * are often elsewhere. The browser also keeps the list of allowed sites on disk,
 * where it would tell what is in the vault.
 */
const ALL_SITES = { origins: ['<all_urls>'] }

export const SITE_ACCESS_REFUSED =
  'Without this permission, Sanctuar cannot read that page. You can open the page and refresh its bookmark from there instead.'

/**
 * Ask for access, unless the user already allowed it. Call it first thing in the
 * click handler, before any await: the browser refuses to ask otherwise.
 */
export async function requestSiteAccess(): Promise<boolean> {
  try {
    const api = typeof browser !== 'undefined' ? browser : chrome
    return await api.permissions.request(ALL_SITES)
  } catch (error) {
    console.warn('Could not ask for access to websites:', error)
    return false
  }
}
