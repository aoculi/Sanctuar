import { vi } from 'vitest'

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: 'local' | 'sync' | 'managed' | 'session'
) => void

const localStore = new Map<string, unknown>()
const listeners = new Set<StorageChangeListener>()

function notifyChanges(
  changes: Record<string, chrome.storage.StorageChange>
) {
  for (const listener of listeners) {
    listener(changes, 'local')
  }
}

function normalizeKeys(
  keys: string | string[] | Record<string, unknown> | null
): string[] {
  if (keys === null) {
    return [...localStore.keys()]
  }
  if (typeof keys === 'string') {
    return [keys]
  }
  if (Array.isArray(keys)) {
    return keys
  }
  return Object.keys(keys)
}

function buildGetResult(keys: string | string[] | Record<string, unknown> | null) {
  const keyList = normalizeKeys(keys)
  const result: Record<string, unknown> = {}
  for (const key of keyList) {
    if (localStore.has(key)) {
      result[key] = localStore.get(key)
    }
  }
  return result
}

export function resetChromeStorage(): void {
  localStore.clear()
  listeners.clear()
}

export function seedChromeStorage(items: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(items)) {
    localStore.set(key, value)
  }
}

export function getChromeStorageSnapshot(): Record<string, unknown> {
  return Object.fromEntries(localStore.entries())
}

export function installChromeStorageMock(): void {
  const localApi = {
    get(
      keys: string | string[] | Record<string, unknown> | null,
      callback?: (items: Record<string, unknown>) => void
    ): Promise<Record<string, unknown>> | void {
      const result = buildGetResult(keys)
      if (typeof callback === 'function') {
        callback(result)
        return
      }
      return Promise.resolve(result)
    },
    set(
      items: Record<string, unknown>,
      callback?: () => void
    ): Promise<void> | void {
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const [key, value] of Object.entries(items)) {
        changes[key] = {
          oldValue: localStore.get(key),
          newValue: value
        }
        localStore.set(key, value)
      }
      notifyChanges(changes)
      if (typeof callback === 'function') {
        callback()
        return
      }
      return Promise.resolve()
    },
    remove(
      keys: string | string[],
      callback?: () => void
    ): Promise<void> | void {
      const keyList = Array.isArray(keys) ? keys : [keys]
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const key of keyList) {
        if (localStore.has(key)) {
          changes[key] = {
            oldValue: localStore.get(key),
            newValue: undefined
          }
          localStore.delete(key)
        }
      }
      if (Object.keys(changes).length > 0) {
        notifyChanges(changes)
      }
      if (typeof callback === 'function') {
        callback()
        return
      }
      return Promise.resolve()
    }
  }

  const chromeMock = {
    storage: {
      local: localApi,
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
