// A password change that changes the vault key too
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

import {
  AuthSessionProvider,
  type AuthSession
} from '@/components/hooks/providers/useAuthSessionProvider'
import {
  loadManifestData,
  ManifestProvider,
  saveManifestData,
  type StoredEncryptedManifest
} from '@/components/hooks/providers/useManifestProvider'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'
import { useQueryAuth } from '@/components/hooks/queries/useQueryAuth'
import { manifestApi } from '@/components/hooks/queries/useQueryVault'
import { CHANGE_PASSWORD_ERRORS, changePassword } from '@/lib/changePassword'
import { getPinStoreKey, STORAGE_KEYS } from '@/lib/constants'
import { encryptManifest, saveManifest } from '@/lib/manifest'
import { rememberSave } from '@/lib/pendingSave'
import { setupPin } from '@/lib/pin'
import { unlock, unlockWithPin, type KeystoreData } from '@/lib/unlock'
import {
  clearVaultStorage,
  lockVault,
  OutdatedKeyError,
  storeVaultKey
} from '@/lib/vaultLock'
import { inspectVersion, restoreVersion } from '@/lib/vaultHistory'
import { base64ToUint8Array, deriveKeyFromPassword } from '@/lib/crypto'

import {
  closeBrowser,
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { bookmark, manifest } from '../../helpers/manifest'

const OLD = 'copper violin marsh'
const NEW = 'seven quiet harbours'
const PIN = '493817'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <AuthSessionProvider>
      <ManifestProvider>
        <ToastProvider>
          <NavigationProvider initialRoute='/login'>
            {children}
          </NavigationProvider>
        </ToastProvider>
      </ManifestProvider>
    </AuthSessionProvider>
  </QueryClientProvider>
)

const stored = <T,>(key: string) => getChromeStorageSnapshot()[key] as T
const session = () => stored<AuthSession>(STORAGE_KEYS.SESSION)
const keystore = () => stored<KeystoreData>(STORAGE_KEYS.KEYSTORE)
const copy = () =>
  stored<StoredEncryptedManifest>(STORAGE_KEYS.ENCRYPTED_MANIFEST)
const account = () => server.accounts.get('sam')!
const serverVault = () => server.manifests.get(account().userId)!
const count = (path: string) =>
  server.paths().filter((each) => each === path).length

async function authenticate(how: 'register' | 'login', password: string) {
  const { result, unmount } = renderHook(() => useQueryAuth(), { wrapper })
  try {
    await act(() => result.current[how].mutateAsync({ login: 'sam', password }))
  } finally {
    unmount()
  }
}

/** Save these bookmarks, like a page that is open */
async function save(...ids: string[]) {
  const open = (await loadManifestData())!
  const saved = await saveManifest(
    {
      ...open,
      manifest: manifest({ items: ids.map((id) => bookmark(id)) }),
      baseSnapshot: open.manifest
    },
    manifestApi
  )
  const data = { ...saved, serverVersion: saved.version }
  await saveManifestData(data)
  return data
}
const ids = async () =>
  (await loadManifestData())!.manifest.items.map(({ id }) => id).sort()
const setPin = () =>
  setupPin(PIN, keystore(), session().userId!, session().userId!)

let server: FakeAuthServer
beforeEach(async () => {
  server = new FakeAuthServer().install()
  await authenticate('register', OLD)
  await save('a')
  server.requests = []
})

it('gives the vault a new key, and opens with the new password only', async () => {
  const before = { keystore: keystore(), version: serverVault().version }
  expect(await changePassword(OLD, NEW)).toEqual({
    isKeyChanged: true,
    isPinRemoved: false
  })

  expect(keystore().mak).not.toBe(before.keystore.mak)
  expect(serverVault().version).toBe(before.version + 1)
  expect(session()).toMatchObject({
    keyId: account().keyId,
    wrappedMk: account().wrappedMk,
    token: server.sessions[0].token
  })
  expect(copy()).toMatchObject(serverVault())
  expect(await ids()).toEqual(['a'])
  for (const secret of [OLD, NEW, before.keystore.mak, keystore().mak]) {
    expect(server.received(secret)).toBe(false)
  }

  // The old key opens nothing that is saved from now on
  await save('a', 'b')
  const now = keystore()
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: before.keystore })
  await expect(loadManifestData()).rejects.toThrow('Failed to decrypt')
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: now })

  await clearVaultStorage()
  await expect(authenticate('login', OLD)).rejects.toMatchObject({
    status: 401
  })
  await authenticate('login', NEW)
  expect(await ids()).toEqual(['a', 'b'])
})

it('opens and restores versions from before each change', async () => {
  const first = serverVault().version
  await changePassword(OLD, NEW)
  await save('a', 'b')
  const second = serverVault().version
  await changePassword(NEW, 'a third password')
  await save('c')

  expect((await inspectVersion(first, manifestApi)).bookmarks).toBe(1)
  expect((await inspectVersion(second, manifestApi)).bookmarks).toBe(2)

  const restored = await restoreVersion(
    first,
    await loadManifestData(),
    manifestApi
  )
  expect(restored.manifest.items.map(({ id }) => id)).toEqual(['a'])
})

it('does not open a later version with an old key', async () => {
  const old = keystore()
  await changePassword(OLD, NEW)
  const now = keystore()
  // Someone with the old key and access to the server puts a vault there
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: old })
  const forged = await encryptManifest(manifest({ items: [] }), 0)
  seedChromeStorage({ [STORAGE_KEYS.KEYSTORE]: now })
  const { version } = server.overwrite(account().userId, forged)
  // And another one over it, as the history has no current version
  server.overwrite(account().userId, { nonce: btoa('x'), ciphertext: 'AAAA' })
  await expect(inspectVersion(version, manifestApi)).rejects.toThrow('decrypt')
})

describe('the PIN', () => {
  it('is removed, as the old key reveals it', async () => {
    await setPin()
    expect(await changePassword(OLD, NEW)).toEqual({
      isKeyChanged: true,
      isPinRemoved: true
    })
    expect(stored(getPinStoreKey(session().userId!))).toBeUndefined()
    expect(stored(STORAGE_KEYS.PIN_SHARE)).toBeUndefined()
    expect(server.pins.size).toBe(0)

    // A new one works
    await setPin()
    const { mak } = keystore()
    closeBrowser()
    await unlockWithPin(PIN)
    expect(keystore().mak).toBe(mak)
  })

  it('of another device is removed at the next sign-in there', async () => {
    await setPin()
    const key = getPinStoreKey(session().userId!)
    const pinStore = stored(key)
    await changePassword(OLD, NEW)
    await clearVaultStorage()
    seedChromeStorage({ [key]: pinStore })
    await authenticate('login', NEW)
    expect(stored(key)).toBeFalsy()
  })

  it('never brings the old key back', async () => {
    await setPin()
    const key = getPinStoreKey(session().userId!)
    const pinStore = stored(key)
    const pins = new Map(server.pins)
    await changePassword(OLD, NEW)
    await lockVault()
    seedChromeStorage({ [key]: pinStore })
    server.pins = pins
    await expect(unlockWithPin(PIN)).rejects.toThrow(OutdatedKeyError)
    expect(keystore()).toBeUndefined()
    expect(stored(key)).toBeFalsy()
  })

  it('cannot be set with the old key', async () => {
    const old = keystore()
    await changePassword(OLD, NEW)
    const { userId } = session()
    await expect(setupPin(PIN, old, userId!, userId!)).rejects.toThrow(
      OutdatedKeyError
    )
    expect(stored(getPinStoreKey(userId!))).toBeFalsy()
  })
})

describe('at the same time', () => {
  it('an unlock with the old password does not bring the old key back', async () => {
    const { userId, kdf, wrappedMk } = session()
    const uek = await deriveKeyFromPassword(OLD, base64ToUint8Array(kdf!.salt))
    await changePassword(OLD, NEW)
    const now = keystore()
    await expect(
      unlock({ uek, userId: userId!, vaultId: userId!, kdf: kdf!, wrappedMk })
    ).rejects.toThrow(OutdatedKeyError)
    expect(keystore()).toEqual(now)
  })

  it('takes what another device saves meanwhile along', async () => {
    const items = [bookmark('a'), bookmark('b')]
    const other = await encryptManifest(
      manifest({ items }),
      serverVault().version + 1
    )
    server.override = (path) => {
      const isFirst = serverVault().nonce !== other.nonce
      if (path === '/auth/rekey' && isFirst) {
        server.overwrite(account().userId, other)
      }
      return undefined
    }
    await changePassword(OLD, NEW)
    expect(count('/auth/rekey')).toBe(2)
    expect(await ids()).toEqual(['a', 'b'])
  })

  it('gives up without changing anything if that goes on', async () => {
    const before = getChromeStorageSnapshot()
    server.override = (path) =>
      path === '/auth/rekey'
        ? { status: 409, body: { error: 'x', code: 'vault_changed' } }
        : undefined
    await expect(changePassword(OLD, NEW)).rejects.toThrow(
      CHANGE_PASSWORD_ERRORS.vaultBusy
    )
    expect(count('/auth/rekey')).toBe(3)
    expect(getChromeStorageSnapshot()).toEqual(before)
  })

  it('merges a save that another page made with the old key', async () => {
    const open = (await loadManifestData())!
    let change: Promise<unknown> | undefined
    const result = await saveManifest(
      {
        ...open,
        manifest: manifest({ items: [bookmark('a'), bookmark('late')] }),
        baseSnapshot: open.manifest
      },
      {
        ...manifestApi,
        save: async (input) => {
          // Encrypted already, but not sent yet
          if (!change) await (change = changePassword(OLD, NEW))
          return manifestApi.save(input)
        }
      }
    )
    expect(result.manifest.items.map(({ id }) => id).sort()).toEqual([
      'a',
      'late'
    ])
  })

  it.each(['lost', 'offline'] as const)(
    'does not lose or double a save without an answer (%s) from before it',
    async (ending) => {
      const open = (await loadManifestData())!
      let isFirst = true
      const result = await saveManifest(
        {
          ...open,
          manifest: manifest({ items: [bookmark('a'), bookmark('late')] }),
          baseSnapshot: open.manifest
        },
        {
          ...manifestApi,
          save: async (input) => {
            if (!isFirst) return manifestApi.save(input)
            isFirst = false
            server.override = (path) =>
              path === '/vault/manifest' ? ending : undefined
            const answer = manifestApi.save(input)
            await answer.catch(() => {})
            server.override = () => undefined
            await changePassword(OLD, NEW)
            return answer
          }
        }
      )
      const items = result.manifest.items.map(({ id }) => id).sort()
      expect(items).toEqual(['a', 'late'])
      expect(serverVault().version).toBe(result.version)
    }
  )

  it('leaves no save in doubt: what was sent before it is refused', async () => {
    await rememberSave({ version: copy().version + 1, nonce: 'sent' })
    await changePassword(OLD, NEW)
    expect(stored(STORAGE_KEYS.PENDING_SAVE)).toBeNull()
  })

  it('a lock stays a lock', async () => {
    server.override = (path) => {
      if (path === '/auth/rekey') void lockVault()
      return undefined
    }
    await changePassword(OLD, NEW)
    expect(keystore()).toBeUndefined()
    const { userId, kdf, wrappedMk } = session()
    const uek = await deriveKeyFromPassword(NEW, base64ToUint8Array(kdf!.salt))
    await unlock({
      uek,
      userId: userId!,
      vaultId: userId!,
      kdf: kdf!,
      wrappedMk
    })
    expect(await ids()).toEqual(['a'])
  })

  it('a logout stays a logout', async () => {
    server.override = (path) => {
      if (path === '/auth/rekey') void clearVaultStorage()
      return undefined
    }
    await changePassword(OLD, NEW)
    expect(session()).toBeUndefined()
    expect(keystore()).toBeUndefined()
    expect(copy()).toBeUndefined()
  })
})

describe('when something goes wrong', () => {
  it('leads to the new password if only the answer was lost', async () => {
    server.override = (path) => (path === '/auth/rekey' ? 'lost' : undefined)
    await expect(changePassword(OLD, NEW)).rejects.toThrow(
      CHANGE_PASSWORD_ERRORS.unknownOutcome
    )
    server.override = () => undefined
    await clearVaultStorage()
    await authenticate('login', NEW)
    expect(await ids()).toEqual(['a'])
  })

  it.each(['/vault/keys', '/vault/manifest'])(
    'changes nothing if %s cannot be read',
    async (failing) => {
      const before = [getChromeStorageSnapshot(), { ...account() }]
      server.override = (path) =>
        path === failing ? { status: 500, body: {} } : undefined
      await expect(changePassword(OLD, NEW)).rejects.toThrow(
        CHANGE_PASSWORD_ERRORS.notPrepared
      )
      expect(count('/auth/rekey') + count('/auth/password')).toBe(0)
      expect([getChromeStorageSnapshot(), account()]).toEqual(before)
    }
  )

  it('works without room for the copy on this device', async () => {
    const { setItem } = { setItem: chrome.storage.local.set }
    chrome.storage.local.set = ((items: object, done: () => void) => {
      if (STORAGE_KEYS.ENCRYPTED_MANIFEST in items) {
        Object.assign(chrome.runtime, { lastError: { message: 'QUOTA' } })
        done()
        Object.assign(chrome.runtime, { lastError: undefined })
        return
      }
      return setItem.call(chrome.storage.local, items, done)
    }) as typeof chrome.storage.local.set
    try {
      await changePassword(OLD, NEW)
    } finally {
      chrome.storage.local.set = setItem
    }
    expect(copy()).toBeUndefined()
    expect(session().token).toBe(server.sessions[0].token)
    expect(await ids()).toEqual(['a'])
  })

  it('keeps the key if the vault on the server does not open', async () => {
    const { mak } = keystore()
    server.overwrite(account().userId, {
      nonce: serverVault().nonce,
      ciphertext: btoa('x'.repeat(99))
    })
    expect((await changePassword(OLD, NEW)).isKeyChanged).toBe(false)
    expect(count('/auth/password')).toBe(1)
    expect(keystore().mak).toBe(mak)
  })

  it('does not replace earlier keys that the server does not tell', async () => {
    await changePassword(OLD, NEW)
    server.requests = []
    server.override = (path) =>
      path === '/vault/keys'
        ? { status: 200, body: { key_id: null, old_keys: null } }
        : undefined
    await expect(changePassword(NEW, 'a third password')).rejects.toThrow(
      CHANGE_PASSWORD_ERRORS.notPrepared
    )
    expect(count('/auth/rekey')).toBe(0)
  })

  it('first gives a restored server what only this device has', async () => {
    const behind = { ...serverVault() }
    await save('a', 'mine')
    server.manifests.set(account().userId, behind)
    server.history = []
    await changePassword(OLD, NEW)
    expect(count('/auth/rekey')).toBe(1)
    expect(await ids()).toEqual(['a', 'mine'])
  })
})

describe('a device that kept a copy from before the change', () => {
  /** The server has forgotten the session of this device, which then comes back */
  async function comeBack() {
    const before = getChromeStorageSnapshot()
    await changePassword(OLD, NEW)
    server.ended.clear()
    await clearVaultStorage()
    seedChromeStorage({
      ...before,
      [STORAGE_KEYS.SESSION]: {
        ...(before[STORAGE_KEYS.SESSION] as AuthSession),
        unknownToServer: true
      }
    })
    closeBrowser()
  }

  it('signs in if the server has what is in it', async () => {
    await comeBack()
    await authenticate('login', NEW)
    expect(await ids()).toEqual(['a'])
    expect(session().keyId).toBe(account().keyId)
  })

  it.each([
    ['is ahead of the server', { version: 99 }],
    // The server was restored, and has another version with that number
    ['is not in the history of the server', { etag: 'another' }],
    ['has no ETag to compare', { etag: null }]
  ])('keeps a copy that %s', async (_name, change) => {
    await comeBack()
    const ahead = { ...copy(), ...change }
    seedChromeStorage({ [STORAGE_KEYS.ENCRYPTED_MANIFEST]: ahead })
    await expect(authenticate('login', NEW)).rejects.toThrow('Sign-in stopped')
    expect(copy()).toEqual(ahead)
  })

  it('keeps it if a repair on another device went without it', async () => {
    await comeBack()
    const before = copy()
    // The other device repairs the vault with the version before this copy
    const mine = getChromeStorageSnapshot()
    await clearVaultStorage()
    await authenticate('login', NEW)
    const open = (await loadManifestData())!
    await saveManifest(
      {
        ...open,
        manifest: {
          ...manifest({ items: [] }),
          recovered: [{ from: before.version - 1, over: before.version }]
        },
        baseSnapshot: open.manifest
      },
      manifestApi
    )
    await clearVaultStorage()
    seedChromeStorage(mine)
    await expect(authenticate('login', NEW)).rejects.toThrow('Sign-in stopped')
    expect(copy()).toEqual(before)
  })

  it.each(['/vault/keys', '/vault/lineage'])(
    'keeps it if %s cannot be read',
    async (failing) => {
      await comeBack()
      const before = copy()
      server.override = (path) =>
        path.startsWith(failing) ? { status: 500, body: {} } : undefined
      await expect(authenticate('login', NEW)).rejects.toMatchObject({
        status: 500
      })
      expect(copy()).toEqual(before)
    }
  )
})

it('stores no key that is not the one of the session', async () => {
  await changePassword(OLD, NEW)
  const now = keystore()
  await expect(storeVaultKey(now, 'another')).rejects.toThrow(OutdatedKeyError)
  await storeVaultKey(now, session().keyId!)
})
