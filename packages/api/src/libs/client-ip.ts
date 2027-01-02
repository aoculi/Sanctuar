// Client address used for rate limiting
import type { Context } from 'hono'
import { BlockList, isIP, isIPv4 } from 'node:net'
import { config } from '../config'

const PEER_ADDRESS = 'peerAddress'

/** Key of a client whose address Bun does not tell */
export const UNKNOWN_CLIENT = 'unknown'

/** Write IPv4-mapped IPv6 addresses (::ffff:1.2.3.4) as plain IPv4 */
function unmapIPv4(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  return mapped ? mapped[1] : address
}

/**
 * Parse the TRUSTED_PROXIES setting
 * @param value - Comma-separated IPs or CIDR ranges
 * @throws Error on an invalid entry, so that a typo is noticed at startup
 */
export function parseTrustedProxies(value: string): BlockList {
  const list = new BlockList()

  for (const entry of value.split(',').map((part) => part.trim())) {
    if (!entry) continue

    const [, rawAddress, prefix] = entry.match(/^([^/%]+)(?:\/(\d+))?$/) ?? []
    // Peers are compared as plain IPv4. A mapped address must not reach
    // addSubnet(): Bun 1.3 then matches every IPv4 address.
    const address = unmapIPv4(rawAddress ?? '')
    const version = isIP(address)
    const maxPrefix = version === 4 ? 32 : 128
    const bits = prefix === undefined ? maxPrefix : Number(prefix)
    const isMappedRange = address !== rawAddress && prefix !== undefined
    if (!version || isMappedRange || bits > maxPrefix) {
      throw new Error(`Invalid TRUSTED_PROXIES entry: "${entry}"`)
    }
    list.addSubnet(address, bits, version === 4 ? 'ipv4' : 'ipv6')
  }

  return list
}

const trustedProxies = parseTrustedProxies(config.server.trustedProxies)

/** Strip the port and brackets that some proxies add to forwarded addresses */
function stripPort(address: string): string {
  const match =
    address.match(/^\[(.+)\](?::\d+)?$/) ??
    address.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/)
  return match ? match[1] : address
}

/**
 * Pick the client address out of a request's peer address and X-Forwarded-For
 *
 * Each proxy appends the address it received the request from, so only the
 * right end of the list can be believed: walk it from there and stop at the
 * first address that is not one of our own proxies. Anything further left was
 * sent by the client.
 */
export function resolveClientIp(
  peer: string,
  forwardedFor: string | undefined,
  trusted: BlockList
): string {
  let client = unmapIPv4(peer)
  const hops = forwardedFor?.split(',') ?? []

  while (
    hops.length > 0 &&
    isIP(client) &&
    trusted.check(client, isIPv4(client) ? 'ipv4' : 'ipv6')
  ) {
    const previous = unmapIPv4(stripPort(hops.pop()!.trim()))
    if (!isIP(previous)) break
    client = previous
  }

  return client
}

/**
 * Group addresses that one client can switch between freely: an IPv6
 * connection usually comes with a whole /64, an IPv4 one with one address
 */
export function toRateLimitKey(address: string): string {
  if (isIP(address) !== 6) return address

  const [head, tail] = address.split('%')[0].toLowerCase().split('::')
  const groups = head ? head.split(':') : []
  if (tail !== undefined) {
    const tailGroups = tail ? tail.split(':') : []
    while (groups.length + tailGroups.length < 8) groups.push('0')
    groups.push(...tailGroups)
  }
  const prefix = groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16))
  return `${prefix.join(':')}::/64`
}

/** Address of the TCP connection, as seen by Bun */
function getPeerAddress(c: Context): string {
  const stored = c.get(PEER_ADDRESS) as string | undefined
  if (stored) return stored
  // Bun passes its server as the env; there is none in tests without a server
  return c.env?.requestIP?.(c.req.raw)?.address ?? UNKNOWN_CLIENT
}

/**
 * Remember the peer address. Bun only knows it for the original Request, which
 * the body limit middleware may replace, so this has to run first.
 */
export function rememberPeerAddress(c: Context): void {
  c.set(PEER_ADDRESS, getPeerAddress(c))
}

let warnedAboutProxy = false

/** Get the key that identifies the client of a request for rate limiting */
export function getClientKey(c: Context): string {
  const peer = unmapIPv4(getPeerAddress(c))
  const forwardedFor = c.req.header('x-forwarded-for')
  const client = resolveClientIp(peer, forwardedFor, trustedProxies)

  if (forwardedFor && client === peer && !warnedAboutProxy) {
    warnedAboutProxy = true
    console.warn(
      `Ignoring X-Forwarded-For from ${peer}. If that is your reverse proxy, ` +
        'add it to TRUSTED_PROXIES: until then all its clients share one rate limit.'
    )
  }

  return toRateLimitKey(client)
}
