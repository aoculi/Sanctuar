import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import {
  fetchVault,
  fetchVaultHistory,
  fetchVaultKeys,
  fetchVaultManifest,
  fetchVaultVersion,
  fetchVersionEtag,
  putVaultManifest,
  VaultManifestResponse,
  VaultResponse
} from '@/api/vault-api'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { type ApiError } from '@/lib/api'
import {
  saveManifest as saveManifestFn,
  type SaveManifestInput,
  type SaveManifestResult
} from '@/lib/manifest'
import type { HistoryApi } from '@/lib/vaultHistory'

const QUERY_KEYS = {
  vault: () => ['vault'] as const,
  manifest: () => ['vault', 'manifest'] as const,
  manifestSave: () => ['vault', 'manifest', 'save'] as const
}

export const manifestApi: HistoryApi = {
  save: putVaultManifest,
  fetch: () => fetchVaultManifest(),
  fetchVersionEtag,
  fetchHistory: fetchVaultHistory,
  fetchVersion: fetchVaultVersion,
  fetchKeys: () => fetchVaultKeys()
}

export function useQueryVault() {
  const queryClient = useQueryClient()
  const { setFlash } = useNavigation()

  const getVault = useQuery<VaultResponse, ApiError>({
    queryKey: QUERY_KEYS.vault(),
    queryFn: () => fetchVault(),
    enabled: false,
    staleTime: 0
  })

  const getManifest = useQuery<VaultManifestResponse, ApiError>({
    queryKey: QUERY_KEYS.manifest(),
    queryFn: () => fetchVaultManifest(),
    enabled: false,
    staleTime: 0,
    retry: false
  })

  const prefetchVaultManifest = async () => {
    await queryClient.prefetchQuery({
      queryKey: QUERY_KEYS.manifest(),
      queryFn: () => fetchVaultManifest()
    })

    const exist = queryClient.getQueryData(QUERY_KEYS.manifest())

    if (!exist) {
      await queryClient.prefetchQuery({
        queryKey: QUERY_KEYS.vault(),
        queryFn: () => fetchVault()
      })

      await queryClient.prefetchQuery({
        queryKey: QUERY_KEYS.manifest(),
        queryFn: () => fetchVaultManifest()
      })

      return true
    }
  }

  const saveManifest = useMutation<
    SaveManifestResult,
    ApiError,
    SaveManifestInput
  >({
    mutationKey: QUERY_KEYS.manifestSave(),
    onMutate: () => {
      setFlash(null)
    },
    mutationFn: (input) => saveManifestFn(input, manifestApi)
  })

  // React Query keeps the variables and result of a save, which hold the
  // decrypted manifest. A save still in flight completes normally.
  const { reset: resetSaveManifest } = saveManifest
  const forgetSavedManifests = useCallback(() => {
    resetSaveManifest()
    const cache = queryClient.getMutationCache()
    cache
      .findAll({ mutationKey: QUERY_KEYS.manifestSave() })
      .forEach((mutation) => cache.remove(mutation))
  }, [queryClient, resetSaveManifest])

  return {
    getVault,
    getManifest,
    prefetchVaultManifest,
    saveManifest,
    forgetSavedManifests
  }
}

export default useQueryVault
