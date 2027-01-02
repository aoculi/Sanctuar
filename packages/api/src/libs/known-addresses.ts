// Addresses that the owner of an account uses, so that somebody else's wrong
// passwords cannot keep the owner from signing in (see rateLimitLogin)
import { config } from '../config'
import { UNKNOWN_CLIENT } from './client-ip'

/** When each address was last used, the longest ago first */
type Addresses = Map<string, number>

/**
 * Per user ID, in memory only: the database holds no addresses. After a restart,
 * an address is known again at the next refresh or sign-in from there.
 *
 * Refreshes have a list of their own, as they only need a session: with a stolen
 * one, they could otherwise push out the addresses where the owner signed in.
 */
const known = new Map<string, { signIns: Addresses; refreshes: Addresses }>()

/** Call it after a successful sign-in or refresh, and never before */
export function rememberAddress(
  userId: string,
  address: string,
  reason: 'signIn' | 'refresh'
): void {
  if (address === UNKNOWN_CLIENT) return
  let user = known.get(userId)
  if (!user) {
    user = { signIns: new Map(), refreshes: new Map() }
    known.set(userId, user)
  }

  const isSignIn = reason === 'signIn' || user.signIns.has(address)
  const addresses = isSignIn ? user.signIns : user.refreshes
  // Moves it to the end
  addresses.delete(address)
  addresses.set(address, Date.now())
  if (addresses.size > config.knownAddresses.maxPerList) {
    addresses.delete(addresses.keys().next().value!)
  }
}

export function isKnownAddress(userId: string, address: string): boolean {
  const user = known.get(userId)
  const usedAt = user?.signIns.get(address) ?? user?.refreshes.get(address)
  return usedAt !== undefined && !isOutdated(usedAt)
}

/**
 * Call it when the other sessions have ended, for the address that ended them: whoever
 * had one, or the password from before, may have used the others
 */
export function rememberOnlyAddress(userId: string, address: string): void {
  forgetAddresses(userId)
  rememberAddress(userId, address, 'signIn')
}

export function forgetAddresses(userId: string): void {
  known.delete(userId)
}

export function forgetOutdatedAddresses(): void {
  for (const [userId, { signIns, refreshes }] of known) {
    for (const addresses of [signIns, refreshes]) {
      for (const [address, usedAt] of addresses) {
        if (isOutdated(usedAt)) addresses.delete(address)
      }
    }
    if (signIns.size + refreshes.size === 0) known.delete(userId)
  }
}

export function forgetAllAddresses(): void {
  known.clear()
}

const isOutdated = (usedAt: number) =>
  Date.now() - usedAt >= config.knownAddresses.keptForMs
