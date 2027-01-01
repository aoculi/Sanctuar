/**
 * A vault in the format that servers and devices hold today. (Real ones use the
 * user id as vault id; they differ here so that a mix-up of both fails.)
 *
 * These bytes were produced WITHOUT the extension's code: native Argon2
 * (@node-rs/argon2), Node's HKDF and ChaCha20-Poly1305, and a separate
 * HChaCha20 checked against its published test vector.
 *
 * If a test using them fails, the change makes existing vaults unreadable.
 * Do not regenerate the values to make it pass: add a new format version and
 * keep reading this one.
 */
import type { ManifestV1 } from '@/lib/types'

export const GOLDEN = {
  userId: 'u_golden_user',
  vaultId: 'v_golden_vault',
  password: 'corrèct horse 🔐 battery',
  pin: '493817',

  kdfSalt: '7tLCfMQ+QywRP4rPV6YaJcLYZbekHHtghIqzeZqm9To=',
  hkdfSalt: 'N1x03wmPqw8ALIyavpveUw==',
  wrappedMk:
    'Q9kfhFEFinBvcnPyYfSB3gIhBNl/sdOR203VxkSeAf1tSWGYBpGMsIjY8tN/aehv' +
    '3Yo31LphLlCL1hb6h98U7c1nKvKMGpcF',
  /** MAK derived from the master key with hkdfSalt */
  mak: 'PKiEA0ZzEOBXQu43y5M2PwvZ4D6O+oETWheAVJGFDDI=',
  /** MAK of accounts that have no hkdf_salt: the KDF salt is used instead */
  legacyMak: 'p7sPogFTB5b1mvPdqx43avBYSdQpWG8fa/+xDFXCW9I=',

  manifestNonce: 'xsuhSDfNEhY3efp1cJ7RcRcjeHD0TqYu',
  manifestCiphertext:
    'R6pza8Cztb/U2Xuf55/pK3Y1rX4KROINqK/iBuzo4LlM5yuiD6B3B4bWkneKPNv+' +
    'wCrehGQgJ1UHb5m1X4cAqatQHj3Dr3ekghJfRXzTN6rQSB4KeFtNQ7nQWm9W2aTk' +
    'tTPe3ezfDe0WG/OrsMejw2i8GxFhjf1A0FhBcO4xY+PwbFVlnIJO5kgjg3mAdKHB' +
    'andf3lrxA4uInaKnfFaTna7Y8vISq/r0IoygownellZ59p7OHa62Un2ptK7c9nDB' +
    'vzqjIXjxU24n+hM0AzJL1WupSdR+Ue62rc3IPrnbwdhmydPDlQjPBjttBV3T63VA' +
    'RTtuyzYh0Wu4J72ABc7lU1mOdJ87Tv83BHWsOjTgkbjqLciFKvleiaZz6yjlvStD' +
    '3jjS8m5NPUMM0oTszmMoaR+woAhQWnCK5WChpuzZ9zlA4eLY9FipjHLxsdsCZXsu' +
    'CW10woLBCvZfQw8SIH7ofcXdf7XNQocDHMAWPe1sA7ZBriB5yuUKILfUnBYeOF4=',

  pinHash: 'Eu97bNv6z0jiinxST2p44rpgJ757UIk7vSjVvvESEHE=',
  pinHashSalt: 'jTP6R/ogYYVNTNRAVhoMgvrefr/9EopZJNvjqZ+eGm8=',
  pinKeySalt: 'TVYC2ggDLOqTGDbCQ46Lljf6H3K64TtdUUQjZG3fQBI=',
  encryptedMak:
    'JsLGDjbsv41/7Mbula/pfwzma9CgODojxMARDl8YVvu1jq2JmJ6Bp7XOc322i3JZ' +
    '52H2/ud03PVg08y0CaBcVUUx6YGxI4rK'
}

export const GOLDEN_MANIFEST: ManifestV1 = {
  version: 7,
  items: [
    {
      id: 'b1',
      url: 'https://example.com/é?q=1',
      title: 'Exämple 🔖',
      note: '',
      picture: '',
      tags: ['t1'],
      collectionId: 'c1',
      pinned: true,
      created_at: 1700000000000,
      updated_at: 1700000000001
    }
  ],
  tags: [
    {
      id: 't1',
      name: 'lecture'
    }
  ],
  collections: [
    {
      id: 'c1',
      name: 'Docs',
      icon: 'Grid',
      created_at: 1700000000000,
      updated_at: 1700000000000
    }
  ]
}
