/**
 * Does the server answer? Known from the requests that are made anyway. What the
 * browser says about being offline is only a reason to ask: it can be wrong, and
 * the server can be on this computer.
 */

let isReachable = true
const listeners = new Set<() => void>()

export const getIsReachable = () => isReachable

export function subscribeToConnection(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Called by the API client after each request */
export function reportConnection(answered: boolean): void {
  if (answered === isReachable) return
  isReachable = answered
  listeners.forEach((listener) => listener())
}
