import { describe, expect, it } from 'bun:test'
import {
  parseTrustedProxies,
  resolveClientIp,
  toRateLimitKey
} from '../../src/libs/client-ip'

describe('resolveClientIp', () => {
  const none = parseTrustedProxies('')
  const local = parseTrustedProxies('127.0.0.0/8, ::1')

  it('ignores X-Forwarded-For when no proxy is configured', () => {
    expect(resolveClientIp('203.0.113.7', '1.2.3.4', none)).toBe('203.0.113.7')
    expect(resolveClientIp('127.0.0.1', '1.2.3.4', none)).toBe('127.0.0.1')
  })

  it('ignores X-Forwarded-For from a peer that is not a trusted proxy', () => {
    expect(resolveClientIp('203.0.113.7', '1.2.3.4', local)).toBe('203.0.113.7')
  })

  it('uses the address added by the trusted proxy', () => {
    expect(resolveClientIp('127.84.17.1', '203.0.113.7', local)).toBe(
      '203.0.113.7'
    )
    expect(resolveClientIp('::ffff:127.0.0.1', '203.0.113.7', local)).toBe(
      '203.0.113.7'
    )
  })

  it('does not believe addresses the client put in front', () => {
    expect(resolveClientIp('127.0.0.1', '1.2.3.4, 203.0.113.7', local)).toBe(
      '203.0.113.7'
    )
  })

  it('skips a chain of trusted proxies', () => {
    const trusted = parseTrustedProxies('127.0.0.1,10.0.0.0/8')
    expect(
      resolveClientIp('127.0.0.1', '1.2.3.4, 203.0.113.7, 10.1.2.3', trusted)
    ).toBe('203.0.113.7')
  })

  it('understands addresses with a port or brackets', () => {
    const resolve = (header: string) =>
      resolveClientIp('127.0.0.1', header, local)
    expect(resolve('203.0.113.7:51234')).toBe('203.0.113.7')
    expect(resolve('[2001:db8::1]')).toBe('2001:db8::1')
    expect(resolve('[2001:db8::1]:443')).toBe('2001:db8::1')
  })

  it('trusts only the given address when it is written as mapped IPv4', () => {
    const mapped = parseTrustedProxies('::ffff:10.0.0.1')
    expect(resolveClientIp('10.0.0.1', '203.0.113.7', mapped)).toBe(
      '203.0.113.7'
    )
    expect(resolveClientIp('198.51.100.1', '203.0.113.7', mapped)).toBe(
      '198.51.100.1'
    )
  })

  it('falls back to the proxy when the header is missing or malformed', () => {
    expect(resolveClientIp('127.0.0.1', undefined, local)).toBe('127.0.0.1')
    expect(resolveClientIp('127.0.0.1', '203.0.113.7, junk', local)).toBe(
      '127.0.0.1'
    )
  })
})

describe('parseTrustedProxies', () => {
  it.each([
    'nginx',
    '1.2.3',
    '10.0.0.0/33',
    '10.0.0.0/',
    '10.0.0.0/8/8',
    '10.0.0.0/0x8',
    '::ffff:10.0.0.0/104',
    'fe80::1%eth0'
  ])('rejects %s', (value) => {
    expect(() => parseTrustedProxies(value)).toThrow('TRUSTED_PROXIES')
  })
})

describe('toRateLimitKey', () => {
  it('keeps IPv4 addresses and unknown values as they are', () => {
    expect(toRateLimitKey('203.0.113.7')).toBe('203.0.113.7')
    expect(toRateLimitKey('unknown')).toBe('unknown')
  })

  it('groups IPv6 addresses by /64', () => {
    const key = toRateLimitKey('2001:db8:0:1::1')
    expect(key).toBe('2001:db8:0:1::/64')
    expect(toRateLimitKey('2001:0DB8:0:1:ffff:1:2:3')).toBe(key)
    expect(toRateLimitKey('2001:db8:0:2::1')).not.toBe(key)
    expect(toRateLimitKey('::1')).toBe('0:0:0:0::/64')
  })
})
