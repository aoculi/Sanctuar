import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { describeDevice } from '../../src/libs/device'

const describeUserAgent = async (userAgent?: string) => {
  const app = new Hono().get('/', (c) => c.json(describeDevice(c)))
  const headers: Record<string, string> = userAgent
    ? { 'User-Agent': userAgent }
    : {}
  const device: any = await (await app.request('/', { headers })).json()
  return [device.browser, device.os]
}

const KHTML = 'AppleWebKit/537.36 (KHTML, like Gecko)'

describe('describeDevice', () => {
  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
      ['Firefox', 'Windows']
    ],
    [
      'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
      ['Firefox', 'Android']
    ],
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${KHTML} Chrome/140.0.0.0 Safari/537.36`,
      ['Chrome', 'macOS']
    ],
    [
      `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${KHTML} Chrome/140.0.0.0 Safari/537.36`,
      ['Chrome', 'ChromeOS']
    ],
    [
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KHTML} Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0`,
      ['Edge', 'Windows']
    ],
    [
      `Mozilla/5.0 (X11; Linux x86_64) ${KHTML} Chrome/140.0.0.0 Safari/537.36 OPR/124.0.0.0`,
      ['Opera', 'Linux']
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
      ['Safari', 'iOS']
    ],
    ['curl/8.14.1', [null, null]],
    [undefined, [null, null]]
  ])('%s', async (userAgent, expected) => {
    expect(await describeUserAgent(userAgent)).toEqual(expected)
  })
})
