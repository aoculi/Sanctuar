import { expect } from 'bun:test'
import { randomBytes } from 'node:crypto'
import type { TestApi } from './api'

const b64 = (bytes: string | Uint8Array) =>
  Buffer.from(bytes).toString('base64')

/** An encrypted manifest to save. It has a new nonce each time, like a real one */
export const manifestBody = (
  version: number,
  content = `vault ${version}`
) => ({
  version,
  nonce: b64(randomBytes(24)),
  ciphertext: b64(content)
})

/** Save it on top of the version with the given ETag. Returns the whole answer */
export const saveManifest = (
  api: TestApi,
  token: string,
  body: object,
  etag?: string
) =>
  api.request('PUT', '/vault/manifest', {
    token,
    body,
    headers: etag === undefined ? {} : { 'If-Match': etag }
  })
