import { describe, expect, it } from 'vitest'
import { STORAGE_KEYS } from '@/lib/constants'
import {
  clearLegacyItems,
  clearStorageItems,
  getStorageItem,
  ownChanges,
  setStorageItem
} from '@/lib/storage'
import {
  closeBrowser,
  getChromeStorageSnapshot,
  getDiskSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'

describe('storage', () => {
  it('never writes the vault key to disk, and loses it with the browser', async () => {
    await setStorageItem(STORAGE_KEYS.KEYSTORE, { mak: 'x' })

    expect(await getStorageItem(STORAGE_KEYS.KEYSTORE)).toEqual({ mak: 'x' })
    expect(getDiskSnapshot()).toEqual({})
    closeBrowser()
    expect(await getStorageItem(STORAGE_KEYS.KEYSTORE)).toBeNull()
  })

  it('removes keys from both areas', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.KEYSTORE]: 1,
      [STORAGE_KEYS.SESSION]: 2,
      [STORAGE_KEYS.API_URL]: 3
    })
    await clearStorageItems([STORAGE_KEYS.SESSION, STORAGE_KEYS.KEYSTORE])
    expect(getChromeStorageSnapshot()).toEqual({ [STORAGE_KEYS.API_URL]: 3 })
  })

  it('removes what earlier versions left readable, which is not a lock', async () => {
    await chrome.storage.local.set({
      keystore: { mak: 'x' },
      manifest: {},
      manifest_meta: {},
      is_locked: false,
      [STORAGE_KEYS.API_URL]: 'kept'
    })
    await setStorageItem(STORAGE_KEYS.KEYSTORE, { mak: 'y' })
    const seen: string[] = []
    chrome.storage.onChanged.addListener((changes, area) => {
      seen.push(...Object.keys(ownChanges(changes, area)))
    })

    await clearLegacyItems()

    expect(getDiskSnapshot()).toEqual({ [STORAGE_KEYS.API_URL]: 'kept' })
    expect(await getStorageItem(STORAGE_KEYS.KEYSTORE)).toEqual({ mak: 'y' })
    expect(seen).not.toContain(STORAGE_KEYS.KEYSTORE)
  })

  it('reads back values via getStorageItem', async () => {
    seedChromeStorage({ api_url: 'http://127.0.0.1:3500' })
    const url = await getStorageItem<string>(STORAGE_KEYS.API_URL)
    expect(url).toBe('http://127.0.0.1:3500')
  })
})
