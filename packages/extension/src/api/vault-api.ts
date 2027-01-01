import { apiClient } from '@/lib/api'

/** With the token of a sign-in that is not stored yet, or of the stored session */
const withToken = (token?: string) =>
  token ? { headers: { Authorization: `Bearer ${token}` } } : undefined

export type VaultResponse = {
  vault_id: string
  version: number
  bytes_total: number
  has_manifest: boolean
  updated_at: number
}

export const fetchVault = (token?: string) =>
  apiClient<VaultResponse>('/vault', withToken(token)).then((r) => r.data)

export type VaultManifestResponse = {
  vault_id: string
  version: number
  etag: string
  nonce: string
  ciphertext: string
  size?: number
  updated_at: number
}

export const fetchVaultManifest = (token?: string) =>
  apiClient<VaultManifestResponse>('/vault/manifest', withToken(token)).then(
    (r) => r.data
  )

export type VaultManifestUpdateResponse = {
  vault_id: string
  version: number
  etag: string
  updated_at: number
}

export type VaultManifestUpdateInput = {
  body: VaultManifestUpdateBody
  headers?: Record<string, string>
}

export type VaultManifestUpdateBody = {
  version: number
  nonce: string
  ciphertext: string
}

export const putVaultManifest = ({ body, headers }: VaultManifestUpdateInput) =>
  apiClient<VaultManifestUpdateResponse>('/vault/manifest', {
    method: 'PUT',
    body,
    headers
  }).then((r) => r.data)
