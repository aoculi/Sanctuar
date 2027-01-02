import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchVaultManifest, putVaultManifest } from '@/api/vault-api'
import { apiClient } from '@/lib/api'
import { getIsReachable, reportConnection } from '@/lib/connection'

import { installChromeStorageMock } from '../../helpers/chrome-storage'

/** Like fetch: rejects when the signal is aborted, before or after the headers */
function stubFetch(answer: (signal: AbortSignal) => Promise<Response>) {
  vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) =>
    Promise.race([
      answer(signal),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      )
    ])
  )
}

/** A body that sends one character of `text` every `ms`, then stays silent */
const slowBody = (signal: AbortSignal, text: string, ms: number, end = true) =>
  new Response(
    new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () =>
          controller.error(new Error('aborted'))
        )
        ;[...text].forEach((char, i) =>
          setTimeout(
            () => controller.enqueue(new TextEncoder().encode(char)),
            ms * (i + 1)
          )
        )
        if (end) setTimeout(() => controller.close(), ms * (text.length + 1))
      }
    })
  )

const FAILED = { status: -1, details: 'NETWORK_ERROR_FAILED' }

beforeEach(() => {
  installChromeStorageMock()
  vi.useFakeTimers()
  reportConnection(true)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a server that stays silent', () => {
  it('counts as no connection after a while', async () => {
    stubFetch(() => new Promise(() => {}))
    const request = apiClient('/x')
    const failed = expect(request).rejects.toMatchObject(FAILED)
    await vi.advanceTimersByTimeAsync(20_000)
    await failed
    expect(getIsReachable()).toBe(false)
  })

  it('counts as no connection when it stops in the middle of an answer', async () => {
    stubFetch(async (signal) => slowBody(signal, '{"a"', 100, false))
    const request = apiClient('/x')
    const failed = expect(request).rejects.toMatchObject(FAILED)
    await vi.advanceTimersByTimeAsync(21_000)
    await failed
  })

  it('is waited for as long as its answer goes on', async () => {
    stubFetch(async (signal) => slowBody(signal, '{"é":1}', 15_000))
    const request = fetchVaultManifest()
    await vi.advanceTimersByTimeAsync(200_000)
    expect(await request).toEqual({ é: 1 })
    expect(getIsReachable()).toBe(true)
  })

  it('gets more time for a large vault', async () => {
    let isOver = false
    stubFetch(() => new Promise(() => {}))
    putVaultManifest({
      body: { version: 1, nonce: '', ciphertext: 'x'.repeat(5_000_000) }
    }).catch(() => (isOver = true))
    // 5 MB at 10 KB/s
    await vi.advanceTimersByTimeAsync(500_000)
    expect(isOver).toBe(false)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(isOver).toBe(true)
  })
})

it('any answer means that the server can be reached', async () => {
  reportConnection(false)
  stubFetch(async () => new Response('{"message":"No"}', { status: 404 }))
  await expect(apiClient('/')).rejects.toMatchObject({ status: 404 })
  expect(getIsReachable()).toBe(true)
})
