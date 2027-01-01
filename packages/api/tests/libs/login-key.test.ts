import { describe, expect, it } from 'bun:test'
import {
  fakeKdfSalt,
  hashLoginKey,
  verifyLoginKey
} from '../../src/libs/login-key'
import { deriveLoginKey, randomLoginKey } from '../helpers/login-key-client'

describe('login key', () => {
  // Any client must get the same result, or it locks its users out.
  // UEK = bytes 0x00 to 0x1f.
  const uek = Uint8Array.from({ length: 32 }, (_, i) => i)
  const loginKey = 'KrWVXt5/Nl9DIKzxxizub/Uou4EpfUfN+eC5KgmZvgk='
  const stored = 'sha256$xQ0Lcv3pcyYi8yJK2j/sygEzZ8yAFLmJqi9aPVLPfX8='

  it('matches the test vector', () => {
    expect(deriveLoginKey(uek)).toBe(loginKey)
    expect(hashLoginKey(loginKey)).toBe(stored)
  })

  it('accepts only the key that was hashed', () => {
    expect(verifyLoginKey(stored, loginKey)).toBe(true)
    expect(verifyLoginKey(stored, randomLoginKey())).toBe(false)
    expect(verifyLoginKey('$argon2id$v=19$m=1,t=1,p=1$a$b', loginKey)).toBe(
      false
    )
    expect(verifyLoginKey('', loginKey)).toBe(false)
  })
})

describe('fakeKdfSalt', () => {
  const secret = Buffer.alloc(32, 7)

  it('is stable per login and as long as a real salt', () => {
    const salt = fakeKdfSalt(secret, 'nobody')
    expect(salt).toHaveLength(32)
    expect(fakeKdfSalt(secret, 'nobody')).toEqual(salt)
    expect(fakeKdfSalt(secret, 'somebody')).not.toEqual(salt)
    expect(fakeKdfSalt(Buffer.alloc(32, 8), 'nobody')).not.toEqual(salt)
  })
})
