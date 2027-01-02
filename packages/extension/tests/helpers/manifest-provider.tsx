import { ReactNode, useEffect, useState } from 'react'
import { beforeAll, vi } from 'vitest'

import { ConfirmProvider } from '@/components/hooks/providers/useConfirmProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { SettingsContext } from '@/components/hooks/providers/useSettingsProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import Toaster from '@/components/ui/Toaster'
import { threeWayMerge } from '@/lib/conflictResolution'
import { getDefaultSettings, type Settings } from '@/lib/storage'
import type { ManifestV1 } from '@/lib/types'

/**
 * In-memory stand-in for ManifestProvider, for tests of the components and
 * hooks that read and save the manifest. Use it with:
 *
 *   vi.mock('@/components/hooks/providers/useManifestProvider', async () =>
 *     (await import('<path>/helpers/manifest-provider')).manifestProviderMock
 *   )
 */
let current: ManifestV1 | null = null
const listeners = new Set<() => void>()

// Loaded late: it uses the module that this file stands in for, which would
// wait for this file, and this file for it
let DeleteWithUndoProvider: typeof import('@/components/hooks/providers/useDeleteWithUndoProvider').DeleteWithUndoProvider
beforeAll(async () => {
  ;({ DeleteWithUndoProvider } = await import(
    '@/components/hooks/providers/useDeleteWithUndoProvider'
  ))
})

/** Called with each manifest the app tries to save; make it reject to fail */
export const save = vi.fn(async (_next: ManifestV1) => {})

export function getManifest(): ManifestV1 {
  if (!current) throw new Error('No manifest: call startFrom() first')
  return current
}

/** Start a test from this manifest; saves then replace it, like in the app */
export function startFrom(manifest: ManifestV1) {
  current = manifest
}

/** The manifest as another tab or the popup just saved it */
export function changeElsewhere(manifest: ManifestV1) {
  current = manifest
  listeners.forEach((listener) => listener())
}

export const manifestProviderMock = {
  useManifest: () => {
    const [, setTick] = useState(0)
    useEffect(() => {
      const listener = () => setTick((n) => n + 1)
      listeners.add(listener)
      return () => void listeners.delete(listener)
    }, [])

    const base = current
    return {
      manifest: base,
      isSaving: false,
      checkLastSave: async () => null,
      reload: async () => {},
      isLoading: false,
      save: async (next: ManifestV1) => {
        await save(next)
        // A handler may save several times from one render: merge, as a 409 does
        current =
          base === current
            ? next
            : threeWayMerge({ base: base!, local: next, remote: current! })
                .merged
        listeners.forEach((listener) => listener())
        return { manifest: current, etag: 'etag', version: 1 }
      }
    }
  }
}

export function TestProviders({
  settings,
  children
}: {
  settings?: Partial<Settings>
  children: ReactNode
}) {
  return (
    <SettingsContext.Provider
      value={{
        settings: { ...getDefaultSettings(), ...settings },
        isLoading: false,
        updateSettings: async () => {}
      }}
    >
      <ToastProvider>
        <NavigationProvider initialRoute='/app'>
          <ConfirmProvider>
            <DeleteWithUndoProvider>{children}</DeleteWithUndoProvider>
          </ConfirmProvider>
        </NavigationProvider>
        <Toaster />
      </ToastProvider>
    </SettingsContext.Provider>
  )
}
