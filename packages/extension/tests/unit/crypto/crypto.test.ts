import { beforeAll, describe, expect, it } from 'vitest'

import {
  base64ToUint8Array,
  decryptAEAD,
  encryptAEAD,
  uint8ArrayToBase64,
  zeroize
} from '@/lib/crypto'
import { whenCryptoReady } from '@/lib/cryptoEnv'

const bytes = (text: string) => new TextEncoder().encode(text)
const flipBit = (data: Uint8Array, index: number) => {
  const copy = data.slice()
  copy[index] ^= 1
  return copy
}

describe('AEAD encryption', () => {
  const key = new Uint8Array(32).fill(7)
  const aad = bytes('user|vault|manifest_v1')
  const plaintext = bytes('https://secret.example/é🔖')

  beforeAll(whenCryptoReady)

  it.each([
    ['nothing', new Uint8Array(0)],
    ['text', plaintext],
    ['1 MB', new Uint8Array(1024 * 1024).fill(42)]
  ])('gives back %s after a round trip', (_name, data) => {
    const { nonce, ciphertext } = encryptAEAD(data, key, aad)

    const decrypted = decryptAEAD(ciphertext, nonce, key, aad)

    expect(uint8ArrayToBase64(decrypted)).toBe(uint8ArrayToBase64(data))
  })

  it('never reuses a nonce', () => {
    const nonces = Array.from({ length: 50 }, () =>
      uint8ArrayToBase64(encryptAEAD(plaintext, key, aad).nonce)
    )

    expect(new Set(nonces).size).toBe(50)
    expect(base64ToUint8Array(nonces[0])).toHaveLength(24)
  })

  it('refuses a wrong key and any altered input', () => {
    const { nonce, ciphertext } = encryptAEAD(plaintext, key, aad)
    const open = (input: {
      ciphertext?: Uint8Array
      nonce?: Uint8Array
      key?: Uint8Array
      aad?: Uint8Array
    }) => {
      const all = { ciphertext, nonce, key, aad, ...input }
      return () => decryptAEAD(all.ciphertext, all.nonce, all.key, all.aad)
    }
    const failure = 'Decryption failed'

    expect(open({})).not.toThrow()
    expect(open({ key: flipBit(key, 31) })).toThrow(failure)
    expect(open({ ciphertext: flipBit(ciphertext, 0) })).toThrow(failure)
    expect(
      open({ ciphertext: flipBit(ciphertext, ciphertext.length - 1) })
    ).toThrow(failure)
    expect(open({ ciphertext: ciphertext.slice(0, -1) })).toThrow(failure)
    expect(open({ nonce: flipBit(nonce, 23) })).toThrow(failure)
    expect(open({ aad: bytes('user|other|manifest_v1') })).toThrow(failure)
  })
})

describe('byte helpers', () => {
  it('encodes base64 like everyone else, whatever the length', () => {
    // 8192 is the chunk size used to build the string
    for (const length of [0, 1, 2, 3, 8191, 8192, 8193, 20000]) {
      const data = Uint8Array.from({ length }, (_, i) => i % 256)

      const encoded = uint8ArrayToBase64(data)

      expect(encoded).toBe(Buffer.from(data).toString('base64'))
      expect(Buffer.from(base64ToUint8Array(encoded))).toEqual(
        Buffer.from(data)
      )
    }
  })

  it('wipes every array it is given', () => {
    const a = new Uint8Array([1, 2])
    const b = new Uint8Array([3])

    zeroize(a, undefined, b)

    expect([...a, ...b]).toEqual([0, 0, 0])
  })
})
