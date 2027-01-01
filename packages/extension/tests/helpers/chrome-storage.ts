import { vi } from 'vitest'

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: 'local' | 'sync' | 'managed' | 'session'
) => void

import { SESSION_AREA_KEYS } from '@/lib/constants'

type Area = 'local' | 'session'
type Items = Record<string, unknown>

const stores: Record<Area, Map<string, unknown>> = {
  local: new Map(),
  session: new Map()
}
const listeners = new Set<StorageChangeListener>()

const areaOf = (key: string): Area =>
  SESSION_AREA_KEYS.includes(key) ? 'session' : 'local'

export function resetChromeStorage(): void {
  stores.local.clear()
  stores.session.clear()
  listeners.clear()
}

/** Put each item in the storage area it belongs to */
export function seedChromeStorage(items: Items): void {
  for (const [key, value] of Object.entries(items)) {
    stores[areaOf(key)].set(key, value)
  }
}

/** Everything stored, on disk and in memory */
export function getChromeStorageSnapshot(): Items {
  return { ...getDiskSnapshot(), ...Object.fromEntries(stores.session) }
}

/** What a copy of the browser profile would contain */
export function getDiskSnapshot(): Items {
  return Object.fromEntries(stores.local)
}

/** What closing the browser does to storage. No page is left to be told */
export function closeBrowser(): void {
  stores.session.clear()
  listeners.clear()
}

function makeArea(area: Area) {
  const store = stores[area]

  const change = (key: string, newValue: unknown) => {
    const oldValue = store.get(key)
    if (newValue === undefined) store.delete(key)
    else store.set(key, newValue)
    return { oldValue, newValue }
  }
  const notify = (
    changes: Record<string, chrome.storage.StorageChange>
  ): void => {
    if (Object.keys(changes).length === 0) return
    for (const listener of [...listeners]) listener(changes, area)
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
        Object.fromEntries(found.map((key) => [key, store.get(key)])),
        callback
      )
    },
    set(items: Items, callback?: () => void) {
      notify(
        Object.fromEntries(
          Object.entries(items).map(([key, value]) => [key, change(key, value)])
        )
      )
      return answer(undefined, callback)
    },
    remove(keys: string | string[], callback?: () => void) {
      const present = [keys].flat().filter((key) => store.has(key))
      notify(
        Object.fromEntries(present.map((key) => [key, change(key, undefined)]))
      )
      return answer(undefined, callback)
    }
  }
}

export function installChromeStorageMock(): void {
  const chromeMock = {
    storage: {
      local: makeArea('local'),
      session: makeArea('session'),
      onChanged: {
        addListener(listener: StorageChangeListener) {
          listeners.add(listener)
        },
        removeListener(listener: StorageChangeListener) {
          listeners.delete(listener)
        }
      }
    },
    runtime: {
      lastError: undefined as chrome.runtime.LastError | undefined
    }
  }

  vi.stubGlobal('chrome', chromeMock)
  vi.stubGlobal('browser', undefined)
}

installChromeStorageMock()
