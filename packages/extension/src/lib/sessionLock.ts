/**
 * One change of the stored session at a time, in all pages and the background.
 *
 * For code that reads the session and writes it back, which would otherwise undo
 * a sign-out in another page. Locks are not reentrant: never use `apiClient` with
 * the stored token while holding it, as that may wait for the lock too.
 *
 * Pages in a Firefox private window share the storage but not the locks. What can
 * go wrong there is being signed out in the middle of a password change.
 */
export async function withSessionLock<T>(change: () => Promise<T>): Promise<T> {
  // Not available in the test environment
  if (!globalThis.navigator?.locks) return change()
  return navigator.locks.request('sanctuar-session', change)
}
