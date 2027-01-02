import { vi } from 'vitest'

import type { StoredManifestData } from '@/components/hooks/providers/useManifestProvider'
import { createApiError } from '@/lib/api'
import { base64ToUint8Array } from '@/lib/crypto'
import {
  decryptManifest,
  encryptManifest,
  saveManifest,
  type EncryptedManifest,
  type EncryptedManifestPayload
} from '@/lib/manifest'
import type { ManifestV1 } from '@/lib/types'
import type { HistoryApi } from '@/lib/vaultHistory'
import { MANIFEST_MAX_SIZE } from '@/lib/vaultSize'

/**
 * The vault routes of a server, for tests with several devices. It follows
 * packages/api/README.md, "Vault history", but never removes a version by itself.
 */
export class FakeVault {
  /** Oldest first; the last one is the vault */
  versions: EncryptedManifest[] = []
  /** Removed from the history. The server still knows their ETags */
  pruned = new Set<number>()
  /** false for a server from before the history */
  keepsHistory = true

  get current() {
    return this.versions[this.versions.length - 1]
  }

  private add(
    body: Omit<EncryptedManifestPayload, 'version'>,
    version = (this.current?.version ?? 0) + 1
  ) {
    this.versions.push({
      ...body,
      version,
      vault_id: 'v',
      etag: `etag-${version}-${body.nonce}`,
      updated_at: 0
    })
    return this.current
  }

  api = {
    save: vi.fn<HistoryApi['save']>(async ({ body, headers }) => {
      if (base64ToUint8Array(body.ciphertext).length > MANIFEST_MAX_SIZE) {
        throw createApiError(413, 'Manifest exceeds maximum size')
      }
      if (
        body.version !== (this.current?.version ?? 0) + 1 ||
        (this.current && headers?.['If-Match'] !== this.current.etag)
      ) {
        throw createApiError(409, 'Version conflict')
      }
      return this.add(body)
    }),
    fetch: vi.fn<HistoryApi['fetch']>(async () => {
      if (!this.current) throw createApiError(404, 'Manifest not found')
      return this.current
    }),
    fetchVersionEtag: vi.fn(async (version: number) =>
      this.keepsHistory
        ? (this.versions.find((v) => v.version === version)?.etag ?? null)
        : null
    ),
    fetchHistory: vi.fn<HistoryApi['fetchHistory']>(async () =>
      this.keepsHistory
        ? this.versions
            .slice(0, -1)
            .filter(({ version }) => !this.pruned.has(version))
            .toReversed()
            .map(({ version, etag }) => ({
              version,
              etag,
              size: 1,
              created_at: 0,
              replaced_at: 0
            }))
        : null
    ),
    fetchKeys: vi.fn<HistoryApi['fetchKeys']>(async () => null),
    fetchVersion: vi.fn<HistoryApi['fetchVersion']>(async (version) => {
      const found = this.versions.find((v) => v.version === version)
      const isOld = found && found !== this.current && this.keepsHistory
      if (!isOld || this.pruned.has(version)) {
        throw createApiError(404, 'Version not found')
      }
      return found
    })
  }

  /**
   * Save from a device that is up to date, which then has the result. With a
   * version that the server had already, as it does after going back to a backup.
   */
  async set(
    next: ManifestV1,
    version = (this.current?.version ?? 0) + 1
  ): Promise<StoredManifestData> {
    this.rollBack(version - 1)
    this.add(await encryptManifest(next, 0), version)
    return this.open()
  }

  /** What someone without the vault key can do with a stolen session */
  overwrite(times = 1) {
    for (let i = 0; i < times; i++) {
      this.add({
        nonce: btoa(`junk ${this.versions.length}`),
        ciphertext: 'AAAA'
      })
    }
  }

  /** Go back to a backup of the database, made at this version */
  rollBack(version: number) {
    this.versions = this.versions.filter((v) => v.version <= version)
  }

  async open(): Promise<StoredManifestData> {
    const { version, etag } = this.current
    const manifest = await decryptManifest(this.current)
    return { manifest, etag, serverVersion: version }
  }

  /** What another device would open */
  content = async () => (await this.open()).manifest

  /** Save a change of a device, which may not be up to date */
  save(device: StoredManifestData, change: Partial<ManifestV1>) {
    return saveManifest(
      {
        ...device,
        manifest: { ...device.manifest, ...change },
        baseSnapshot: device.manifest
      },
      this.api
    )
  }
}
