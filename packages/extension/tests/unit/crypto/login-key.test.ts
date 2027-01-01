import { expect, it } from 'vitest'

import { deriveLoginKey } from '@/lib/crypto'

// Same vector as packages/api/tests/libs/login-key.test.ts. If it fails, the
// change locks every account out: do not adapt the value.
it('derives the login key that the server expects', () => {
  const uek = Uint8Array.from({ length: 32 }, (_, i) => i)
  expect(deriveLoginKey(uek)).toBe(
    'KrWVXt5/Nl9DIKzxxizub/Uou4EpfUfN+eC5KgmZvgk='
  )
})
