import { useMutation } from '@tanstack/react-query'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { openLocalCopy } from '@/lib/localCopy'

export const QUERY_KEYS = {
  open: () => ['local-copy', 'open'] as const
}

/** Open the vault copy on this device with the password, without the server */
export function useQueryLocalCopy() {
  const { setManifestFromLogin } = useManifest()

  return useMutation<void, Error, string>({
    mutationKey: QUERY_KEYS.open(),
    retry: false,
    mutationFn: async (password) => {
      // Show the progress first: deriving the keys blocks the page
      await new Promise((resolve) => setTimeout(resolve, 50))
      setManifestFromLogin(await openLocalCopy(password))
    }
  })
}
