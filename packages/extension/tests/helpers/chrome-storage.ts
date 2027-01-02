import { vi } from 'vitest'

import { SESSION_AREA_KEYS } from '@/lib/constants'

type Changes = Record<string, chrome.storage.StorageChange>
type StorageChangeListener = (
  changes: Changes,
  areaName: 'local' | 'sync' | 'managed' | 'session'
) => void
type Area = 'local' | 'session'
type Items = Record<string, unknown>

const areaOf = (key: string): Area =>
  SESSION_AREA_KEYS.includes(key) ? 'session' : 'local'

/** What is stored is a copy, and only what JSON can hold, as in Chrome */
const copy = <T>(value: T): T =>
  value === undefined ? value : JSON.parse(JSON.stringify(value))

/** `chrome.storage` of one browser profile, in memory */
export class ChromeStorage {
  private stores: Record<Area, Map<string, unknown>> = {
    local: new Map(),
    session: new Map()
  }
  private listeners = new Set<StorageChangeListener>()

  clear() {
    this.stores.local.clear()
    this.closeBrowser()
  }

  /** What closing the browser does to storage. No page is left to be told */
  closeBrowser() {
    this.stores.session.clear()
    this.listeners.clear()
  }

  /** Put each item in the storage area it belongs to */
  seed(items: Items) {
    for (const [key, value] of Object.entries(items)) {
      this.stores[areaOf(key)].set(key, copy(value))
    }
  }

  /** What a copy of the browser profile would contain */
  onDisk(): Items {
    return Object.fromEntries(this.stores.local)
  }

  inMemory(): Items {
    return Object.fromEntries(this.stores.session)
  }

  private makeArea(area: Area) {
    const store = this.stores[area]

    const change = (key: string, newValue: unknown) => {
      const oldValue = store.get(key)
      if (newValue === undefined) store.delete(key)
      else store.set(key, copy(newValue))
      return { oldValue, newValue: copy(newValue) }
    }
    const notify = (changes: Changes): void => {
      if (Object.keys(changes).length === 0) return
      for (const listener of [...this.listeners]) listener(changes, area)
    }
    const answer = <T>(result: T, callback?: (result: T) => void) =>
      callback ? callback(result) : Promise.resolve(result)

    return {
      get(
        keys: string | string[] | Items | null,
        callback?: (items: Items) => void
      ) {
        const wanted =
          keys === null
            ? [...store.keys()]
            : typeof keys === 'string'
              ? [keys]
              : Array.isArray(keys)
                ? keys
                : Object.keys(keys)
        const found = wanted.filter((key) => store.has(key))
        return answer(
          Object.fromEntries(found.map((key) => [key, copy(store.get(key))])),
          callback
        )
      },
      set(items: Items, callback?: () => void) {
        notify(
          Object.fromEntries(
            Object.entries(items).map(([key, value]) => [
              key,
              change(key, value)
            ])
          )
        )
        return answer(undefined, callback)
      },
      remove(keys: string | string[], callback?: () => void) {
        const present = [keys].flat().filter((key) => store.has(key))
        notify(
          Object.fromEntries(
            present.map((key) => [key, change(key, undefined)])
          )
        )
        return answer(undefined, callback)
      }
    }
  }

  api = {
    local: this.makeArea('local'),
    session: this.makeArea('session'),
    onChanged: {
      addListener: (listener: StorageChangeListener) =>
        void this.listeners.add(listener),
      removeListener: (listener: StorageChangeListener) =>
        void this.listeners.delete(listener)
    }
  }
}

/** The one of the tests that do not use a whole `Browser` (see tests/journeys) */
const storage = new ChromeStorage()

export const resetChromeStorage = () => storage.clear()
export const seedChromeStorage = (items: Items) => storage.seed(items)
export const closeBrowser = () => storage.closeBrowser()
export const getDiskSnapshot = () => storage.onDisk()

/** Everything stored, on disk and in memory */
export const getChromeStorageSnapshot = (): Items => ({
  ...storage.onDisk(),
  ...storage.inMemory()
})

export function installChromeStorageMock(): void {
  vi.stubGlobal('chrome', {
    storage: storage.api,
    runtime: {
      lastError: undefined as chrome.runtime.LastError | undefined
    }
  })
  vi.stubGlobal('browser', undefined)
}
