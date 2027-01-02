import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { fetchLogin } from '@/api/auth-api'
import { apiClient } from '@/lib/api'
import {
  getLockStateKey,
  getPinStoreKey,
  getSettingsKey,
  STORAGE_KEYS
} from '@/lib/constants'
import { checkSession } from '@/lib/sessionCheck'
import {
  endSession,
  forgetDeletedAccount,
  type SignOutNotice
} from '@/lib/sessionEnd'
import { setStorageItem } from '@/lib/storage'
import { unlockWithPin } from '@/lib/unlock'
import { clearVaultStorage } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'
import { makeKeystore, makePinStore, makeSession } from '../../helpers/fixtures'

const keys = () => Object.keys(getChromeStorageSnapshot()).sort()
const stored = <T>(key: string) => getChromeStorageSnapshot()[key] as T
const notice = () => stored<SignOutNotice>(STORAGE_KEYS.SIGN_OUT_NOTICE)

const MARK = 'login_key_account:abc'
let server: FakeAuthServer
let userId: string
let token: string

/** A device with an open vault and a PIN */
beforeEach(() => {
  server = new FakeAuthServer().install()
  userId = server.addPasswordAccount('sam').userId
  token = server.addSession(userId).token
  seedChromeStorage({
    [STORAGE_KEYS.SESSION]: makeSession({ userId, token }),
    [STORAGE_KEYS.KEYSTORE]: makeKeystore(),
    [STORAGE_KEYS.PIN_SHARE]: { pinId: 'p', share: 's' },
    [STORAGE_KEYS.ENCRYPTED_MANIFEST]: { ciphertext: 'x' },
    [STORAGE_KEYS.LAST_COLLECTION]: 'c1',
    [getPinStoreKey(userId)]: makePinStore({ userId }),
    [getLockStateKey(userId)]: { failedPinAttempts: 1 },
    [getSettingsKey(userId)]: { useCodePin: true },
    [getPinStoreKey('u_other')]: makePinStore({ userId: 'u_other' }),
    [STORAGE_KEYS.API_URL]: 'http://127.0.0.1:3500',
    [MARK]: true
  })
})

describe('a request with a session that is over', () => {
  it('signs out after a sign-out elsewhere, and keeps a PIN that needs the server', async () => {
    const pinStore = { ...makePinStore({ userId }), version: 2 }
    seedChromeStorage({ [getPinStoreKey(userId)]: pinStore })
    server.endSessions(() => true)
    await expect(apiClient('/vault')).rejects.toMatchObject({
      status: 401,
      code: 'session_revoked'
    })
    expect(keys()).toEqual(
      [
        STORAGE_KEYS.API_URL,
        STORAGE_KEYS.SIGN_OUT_NOTICE,
        getSettingsKey(userId),
        getPinStoreKey(userId),
        getLockStateKey(userId),
        getPinStoreKey('u_other'),
        MARK
      ].sort()
    )
    expect(notice()).toEqual({
      reason: 'session_revoked',
      vaultWasOpen: true,
      pinWasRemoved: false
    })
  })

  it('drops a PIN of an earlier version, which this device can try alone', async () => {
    server.endSessions(() => true)
    await expect(apiClient('/vault')).rejects.toMatchObject({
      status: 401,
      code: 'session_revoked'
    })
    expect(keys()).toEqual(
      [
        STORAGE_KEYS.API_URL,
        STORAGE_KEYS.SIGN_OUT_NOTICE,
        getSettingsKey(userId),
        getPinStoreKey('u_other'),
        MARK
      ].sort()
    )
    expect(notice()).toEqual({
      reason: 'session_revoked',
      vaultWasOpen: true,
      pinWasRemoved: true
    })
  })

  it('keeps the PIN after 30 days without connecting', async () => {
    seedChromeStorage({
      [getPinStoreKey(userId)]: { ...makePinStore({ userId }), version: 2 }
    })
    server.endSessions(() => true, 'session_expired')
    await expect(apiClient('/vault')).rejects.toMatchObject({ status: 401 })
    expect(keys()).toContain(getPinStoreKey(userId))
    expect(keys()).not.toContain(STORAGE_KEYS.SESSION)
    expect(keys()).not.toContain(STORAGE_KEYS.ENCRYPTED_MANIFEST)
  })

  it('removes everything of an account that was deleted elsewhere', async () => {
    server.endSessions(() => true, 'account_deleted')
    await expect(apiClient('/vault')).rejects.toMatchObject({ status: 401 })
    expect(keys()).toEqual(
      [
        STORAGE_KEYS.API_URL,
        STORAGE_KEYS.SIGN_OUT_NOTICE,
        getPinStoreKey('u_other'),
        MARK
      ].sort()
    )
  })

  it.each([
    ['is down', { status: 502, body: '<html>' }],
    ['is out of reach', 'offline' as const]
  ])('keeps the vault if the server %s', async (_name, reply) => {
    const before = getChromeStorageSnapshot()
    server.override = () => reply
    await expect(apiClient('/vault')).rejects.toBeTruthy()
    expect(getChromeStorageSnapshot()).toEqual(before)
  })

  it.each([
    ['gives no reason', { error: 'Invalid session' }],
    ['gives an unknown reason', { code: 'whatever' }]
  ])(
    'keeps the vault and marks the session if the server %s',
    async (_name, body) => {
      const before = getChromeStorageSnapshot()
      server.override = () => ({ status: 401, body })
      await expect(apiClient('/vault')).rejects.toBeTruthy()
      expect(getChromeStorageSnapshot()).toEqual({
        ...before,
        [STORAGE_KEYS.SESSION]: {
          ...(before[STORAGE_KEYS.SESSION] as AuthSession),
          unknownToServer: true
        }
      })

      // The right database is back
      server.override = () => undefined
      await checkSession()
      expect(getChromeStorageSnapshot()).toMatchObject(before)
      expect(stored<AuthSession>(STORAGE_KEYS.SESSION)).not.toHaveProperty(
        'unknownToServer'
      )
    }
  )

  it('does not bring back a session that is logged out during the request', async () => {
    server.override = () => {
      void clearVaultStorage()
      return { status: 401, body: {} }
    }
    await expect(apiClient('/vault')).rejects.toBeTruthy()
    expect(keys()).not.toContain(STORAGE_KEYS.SESSION)
  })

  it('does not bring back a session that is logged out while marking it', async () => {
    server.override = () => ({ status: 401, body: {} })
    const { local } = chrome.storage
    const set = local.set.bind(local) as (...args: unknown[]) => void
    vi.spyOn(local, 'set').mockImplementationOnce(((...args: unknown[]) => {
      void clearVaultStorage().then(() => set(...args))
    }) as typeof local.set)
    await expect(apiClient('/vault')).rejects.toBeTruthy()
    expect(keys()).not.toContain(STORAGE_KEYS.SESSION)
  })

  it('does not take a page of a proxy for a session that is known', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({
        userId,
        token,
        unknownToServer: true
      })
    })
    server.override = () => ({ status: 200, body: '<html>' })
    await checkSession()
    expect(stored<AuthSession>(STORAGE_KEYS.SESSION).unknownToServer).toBe(true)
  })

  it('does not blame the session for a wrong password at sign-in', async () => {
    server.accounts.get('sam')!.password = 'right'
    const before = getChromeStorageSnapshot()
    await expect(
      fetchLogin({ login: 'sam', password: 'wrong' })
    ).rejects.toMatchObject({ status: 401 })
    expect(getChromeStorageSnapshot()).toEqual(before)
  })

  it('does not sign out a session that started meanwhile', async () => {
    server.endSessions(() => true)
    const next = server.addSession(userId)
    server.override = () => {
      // Another page changed the password during the request
      void setStorageItem(
        STORAGE_KEYS.SESSION,
        makeSession({ userId, token: next.token })
      )
      return undefined
    }
    await expect(apiClient('/vault')).rejects.toMatchObject({ status: 401 })
    expect(stored<AuthSession>(STORAGE_KEYS.SESSION).token).toBe(next.token)
    expect(keys()).toContain(STORAGE_KEYS.KEYSTORE)
    expect(notice()).toBeUndefined()
  })

  it('does not sign out because of a token the caller gave', async () => {
    server.endSessions(() => true)
    await expect(
      apiClient('/vault', { headers: { Authorization: `Bearer ${token}` } })
    ).rejects.toMatchObject({ code: 'session_revoked' })
    expect(keys()).toContain(STORAGE_KEYS.SESSION)
  })
})

describe('a request with an expired access token', () => {
  beforeEach(() => {
    server.sessions[0].tokenExpired = true
  })

  it('renews the token and sends the request again, once', async () => {
    await expect(apiClient('/vault')).resolves.toMatchObject({ status: 200 })
    expect(server.paths()).toEqual(['/vault', '/auth/refresh', '/vault'])
    expect(stored<AuthSession>(STORAGE_KEYS.SESSION).token).toBe(
      server.sessions[0].token
    )
  })

  it('also does so if an older server does not say that it expired', async () => {
    server.override = (path) =>
      path === '/vault' && !server.paths().includes('/auth/refresh')
        ? { status: 401, body: { error: 'Unauthorized' } }
        : undefined
    await expect(apiClient('/vault')).resolves.toMatchObject({ status: 200 })
    expect(stored<AuthSession>(STORAGE_KEYS.SESSION)).not.toHaveProperty(
      'unknownToServer'
    )
  })

  it('does not keep trying', async () => {
    server.override = (path) =>
      path === '/vault'
        ? { status: 401, body: { code: 'token_invalid' } }
        : undefined
    await expect(apiClient('/vault')).rejects.toMatchObject({ status: 401 })
    expect(server.paths()).toHaveLength(3)
    expect(keys()).toContain(STORAGE_KEYS.KEYSTORE)
  })

  it('signs out if the session has ended too', async () => {
    server.override = (path) => {
      if (path === '/auth/refresh') server.endSessions(() => true)
      return undefined
    }
    await expect(apiClient('/vault')).rejects.toMatchObject({
      code: 'session_revoked'
    })
    expect(keys()).not.toContain(STORAGE_KEYS.SESSION)
  })

  it('never sends a request of one account with the token of another', async () => {
    const other = server.addPasswordAccount('kim')
    const next = server.addSession(other.userId)
    server.override = (path) => {
      if (path === '/auth/refresh') {
        void setStorageItem(
          STORAGE_KEYS.SESSION,
          makeSession({ userId: other.userId, token: next.token })
        )
      }
      return undefined
    }
    await expect(apiClient('/vault')).rejects.toMatchObject({ status: 401 })
    expect(server.paths()).toEqual(['/vault', '/auth/refresh'])
  })
})

it('ignores the end of a session that is not the stored one', async () => {
  const before = getChromeStorageSnapshot()
  await endSession('an-older-token', 'session_revoked')
  expect(getChromeStorageSnapshot()).toEqual(before)
})

it('leaves another account alone when forgetting a deleted one', async () => {
  await forgetDeletedAccount('u_other')
  expect(keys()).not.toContain(getPinStoreKey('u_other'))
  expect(keys()).toEqual(
    expect.arrayContaining([
      STORAGE_KEYS.SESSION,
      STORAGE_KEYS.ENCRYPTED_MANIFEST,
      getPinStoreKey(userId)
    ])
  )
})

it('does not store a PIN of an account that is deleted during its setup', async () => {
  const { setupPin } = await import('@/lib/pin')
  server.override = (path) => {
    if (path.startsWith('/pin/')) void endSession(token, 'account_deleted')
    return undefined
  }
  const keystore = makeKeystore({ mak: btoa('k'.repeat(32)) })
  await expect(setupPin('493817', keystore, userId, userId)).rejects.toThrow(
    'You were signed out'
  )
  expect(keys()).not.toContain(getPinStoreKey(userId))
  expect(keys()).not.toContain(STORAGE_KEYS.PIN_SHARE)
})

it('does not bring back a session that ended during a PIN unlock', async () => {
  const { setupPin } = await import('@/lib/pin')
  const keystore = makeKeystore({ mak: btoa('k'.repeat(32)) })
  await setupPin('493817', keystore, userId, userId)
  const unlocking = unlockWithPin('493817')
  await endSession(token, 'session_revoked')
  await expect(unlocking).rejects.toThrow()
  expect(keys()).not.toContain(STORAGE_KEYS.SESSION)
  expect(keys()).not.toContain(STORAGE_KEYS.KEYSTORE)
})

describe('the check in the background', () => {
  const setExpiry = (expiresAt: number) =>
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({ userId, token, expiresAt })
    })

  it('signs out an idle device that was signed out elsewhere', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    server.endSessions(() => true)
    await checkSession()
    expect(keys()).not.toContain(STORAGE_KEYS.KEYSTORE)
    expect(notice().reason).toBe('session_revoked')
  })

  it('only looks while the token is fresh, and not at every start', async () => {
    const before = getChromeStorageSnapshot()
    await checkSession()
    await checkSession()
    expect(server.paths()).toEqual(['/auth/session'])
    const { [STORAGE_KEYS.LAST_SESSION_CHECK]: lastCheck, ...rest } =
      getChromeStorageSnapshot()
    expect(rest).toEqual(before)

    await setStorageItem(
      STORAGE_KEYS.LAST_SESSION_CHECK,
      (lastCheck as number) - 299_000
    )
    await checkSession()
    expect(server.paths()).toHaveLength(2)
  })

  it('renews a token that expires soon', async () => {
    setExpiry(Date.now() + 60_000)
    await checkSession()
    expect(server.paths()).toEqual(['/auth/refresh'])
    expect(stored<AuthSession>(STORAGE_KEYS.SESSION).token).not.toBe(token)
  })

  it('does not ask at every start about a session that is refused', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({
        userId,
        token,
        expiresAt: 1,
        unknownToServer: true,
        isTooOld: true
      })
    })
    server.endSessions(() => true, 'session_too_old')
    await checkSession()
    const asked = server.paths().length
    await checkSession()
    await checkSession()
    expect(server.paths()).toHaveLength(asked)
  })

  it('forgets that a session was too old once it is renewed', async () => {
    seedChromeStorage({
      [STORAGE_KEYS.SESSION]: makeSession({
        userId,
        token,
        unknownToServer: true,
        isTooOld: true
      })
    })
    server.sessions[0].tokenExpired = true
    await checkSession()
    const renewed = stored<AuthSession>(STORAGE_KEYS.SESSION)
    expect(renewed.token).not.toBe(token)
    expect(renewed).not.toHaveProperty('unknownToServer')
    expect(renewed).not.toHaveProperty('isTooOld')
  })

  it('changes nothing when offline', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = getChromeStorageSnapshot()
    server.override = () => 'offline'
    await checkSession()
    expect(getChromeStorageSnapshot()).toMatchObject(before)
  })
})
