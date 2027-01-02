import { apiClient, type ApiError } from '@/lib/api'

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
  key_id?: string
}

export const putVaultManifest = ({ body, headers }: VaultManifestUpdateInput) =>
  apiClient<VaultManifestUpdateResponse>('/vault/manifest', {
    method: 'PUT',
    body,
    headers
  }).then((r) => r.data)

/** An earlier version of the vault that the server still has */
export type VaultHistoryEntry = {
  version: number
  etag: string
  size: number
  created_at: number
  replaced_at: number
}

/** Servers of earlier versions do not have this route */
const nullIfNotFound = (error: ApiError) => {
  if (error.status === 404) return null
  throw error
}

export type VaultKeysResponse = {
  key_id: string | null
  /** The keys before it, see lib/oldKeys */
  old_keys: string | null
}

/** @returns null if the server cannot change vault keys */
export const fetchVaultKeys = (token?: string) =>
  apiClient<VaultKeysResponse>('/vault/keys', withToken(token)).then(
    (r) => r.data,
    nullIfNotFound
  )

/** @returns Newest first, or null if the server does not keep a history */
export const fetchVaultHistory = () =>
  apiClient<{ versions: VaultHistoryEntry[] }>('/vault/history').then(
    (r) => r.data.versions,
    nullIfNotFound
  )

export const fetchVaultVersion = (version: number) =>
  apiClient<VaultManifestResponse>(`/vault/history/${version}`).then(
    (r) => r.data
  )

/**
 * The ETag that a version has or had on this server, also once its content is gone
 * @returns null if the server has no record of it, or does not keep any
 */
export const fetchVersionEtag = (version: number, token?: string) =>
  apiClient<{ etag: string | null }>(
    `/vault/lineage/${version}`,
    withToken(token)
  ).then((r) => r.data.etag, nullIfNotFound)
