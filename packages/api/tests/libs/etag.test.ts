import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { computeEtag, computeFingerprint } from '../../src/libs/etag'

const nonce = Buffer.alloc(24, 1)
const ciphertext = Buffer.from('encrypted')

describe('the ETag of a manifest', () => {
  const etag = computeEtag('vlt_a', 1, nonce, ciphertext)

  it('is a SHA-256 in base64url of the vault, version, nonce and content', () => {
    const expected = createHash('sha256')
      .update('vlt_a')
      .update('1')
      .update(nonce)
      .update(ciphertext)
      .digest('base64url')
    expect(etag).toBe(expected)
  })

  it('changes with each of them', () => {
    const others = [
      computeEtag('vlt_b', 1, nonce, ciphertext),
      computeEtag('vlt_a', 2, nonce, ciphertext),
      computeEtag('vlt_a', 1, Buffer.alloc(24, 2), ciphertext),
      computeEtag('vlt_a', 1, nonce, Buffer.from('Encrypted'))
    ]
    expect(new Set([etag, ...others]).size).toBe(5)
  })
})

it('the fingerprint changes with the nonce and the content only', () => {
  const fingerprint = computeFingerprint(nonce, ciphertext)
  expect(fingerprint).toHaveLength(32)
  expect(computeFingerprint(nonce, ciphertext)).toEqual(fingerprint)
  expect(computeFingerprint(Buffer.alloc(24, 2), ciphertext)).not.toEqual(
    fingerprint
  )
  expect(computeFingerprint(nonce, Buffer.from('Encrypted'))).not.toEqual(
    fingerprint
  )
})
