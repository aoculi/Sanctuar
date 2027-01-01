import { describe, expect, it } from 'vitest'
import { STORAGE_KEYS } from '@/lib/constants'
import { getStorageItem, setStorageItems } from '@/lib/storage'
import { getChromeStorageSnapshot, seedChromeStorage } from '../../helpers/chrome-storage'

describe('setStorageItems', () => {
  it('writes multiple keys in one operation', async () => {
    await setStorageItems({
      [STORAGE_KEYS.KEYSTORE]: { mak: 'x' },
      [STORAGE_KEYS.IS_SOFT_LOCKED]: false
    })

    const snapshot = getChromeStorageSnapshot()
    expect(snapshot[STORAGE_KEYS.KEYSTORE]).toEqual({ mak: 'x' })
    expect(snapshot[STORAGE_KEYS.IS_SOFT_LOCKED]).toBe(false)
  })

  it('reads back values via getStorageItem', async () => {
    seedChromeStorage({ api_url: 'http://127.0.0.1:3500' })
    const url = await getStorageItem<string>(STORAGE_KEYS.API_URL)
    expect(url).toBe('http://127.0.0.1:3500')
  })
})
