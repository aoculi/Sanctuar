import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('hash-wasm', async (importOriginal) => {
  const { withLightArgon2 } = await import('../../helpers/light-argon2')
  return withLightArgon2(await importOriginal<typeof import('hash-wasm')>())
})

import { STORAGE_KEYS } from '@/lib/constants'
import {
  base64ToUint8Array,
  deriveKeyFromPassword,
  deriveLoginKey
} from '@/lib/crypto'
import {
  ACCOUNT_CREATED,
  registerAccount,
  SIGN_IN_ERRORS,
  signIn,
  switchToLoginKey
} from '@/lib/signIn'
import { setApiUrl } from '@/lib/storage'
import { clearVaultStorage } from '@/lib/vaultLock'

import {
  getChromeStorageSnapshot,
  seedChromeStorage
} from '../../helpers/chrome-storage'
import { FakeAuthServer } from '../../helpers/fake-auth-server'

const PASSWORD = 'copper violin marsh'
const sam = { login: 'sam', password: PASSWORD }

let server: FakeAuthServer
beforeEach(() => {
  server = new FakeAuthServer().install()
})

const loginKeyFor = async (password: string, salt: string) =>
  deriveLoginKey(
    await deriveKeyFromPassword(password, base64ToUint8Array(salt))
  )

describe('new accounts', () => {
  it('register, then sign in, without sending the password', async () => {
    const registered = await registerAccount(sam)
    const signedIn = await signIn(sam)

    expect(signedIn.needsSwitch).toBe(false)
    expect(signedIn.uek).toEqual(registered.uek)
    expect(server.received(PASSWORD)).toBe(false)
    const { kdfSalt, hkdfSalt, authKey } = server.accounts.get('sam')!
    expect(base64ToUint8Array(kdfSalt)).toHaveLength(32)
    expect(base64ToUint8Array(hkdfSalt!)).toHaveLength(16)
    expect(authKey).toBe(await loginKeyFor(PASSWORD, kdfSalt))
  })

  it('get their own salts', async () => {
    await registerAccount(sam)
    await registerAccount({ ...sam, login: 'kim' })
    const [a, b] = [...server.accounts.values()]
    expect(a.kdfSalt).not.toBe(b.kdfSalt)
    expect(a.hkdfSalt).not.toBe(b.hkdfSalt)
  })

  it('say what to do when the login is taken', async () => {
    await registerAccount(sam)
    await expect(registerAccount(sam)).rejects.toMatchObject({
      status: 409,
      message: SIGN_IN_ERRORS.loginTaken
    })
  })

  it('need no second request, which the limit could refuse', async () => {
    server.triesLeft = 1
    const { loginData } = await registerAccount(sam)
    expect(loginData.token).toBeTruthy()
    expect(server.paths()).toEqual(['/auth/prelogin', '/auth/register'])
  })

  it('say how long to wait if nothing was created', async () => {
    server.triesLeft = 0
    await expect(registerAccount(sam)).rejects.toMatchObject({
      status: 429,
      message: 'Too many tries. Try again in 40 seconds.'
    })
    expect(server.accounts.size).toBe(0)
  })

  it('sign in by themselves on a server that only registers', async () => {
    server.registerLogsIn = false
    const { loginData } = await registerAccount(sam)
    expect(loginData.token).toBeTruthy()
    expect(server.paths().at(-1)).toBe('/auth/login')
  })

  it.each([
    ['limits logins', 'Wait 40 seconds, then sign in.'],
    ['is out of reach', 'Sign in to continue.']
  ])('say that they exist if such a server then %s', async (problem, next) => {
    server.registerLogsIn = false
    server.triesLeft = 1
    if (problem === 'is out of reach') {
      server.override = (path) =>
        path === '/auth/login' ? 'offline' : undefined
    }
    await expect(registerAccount(sam)).rejects.toMatchObject({
      code: ACCOUNT_CREATED,
      message: `Your account was created. ${next}`
    })
  })

  it.each(['kdf_salt', 'hkdf_salt'])(
    'stop before making a vault if the server kept another %s',
    async (field) => {
      server.override = (path, body) => {
        if (path === '/auth/register') body[field] = btoa('x'.repeat(32))
        return undefined
      }
      await expect(registerAccount(sam)).rejects.toMatchObject({
        message: SIGN_IN_ERRORS.invalidAnswer
      })
    }
  )

  it('refuse a server that changes the salt after the login key was made', async () => {
    await registerAccount(sam)
    server.override = (path) => {
      if (path === '/auth/login') {
        server.accounts.get('sam')!.kdfSalt = btoa('x'.repeat(32))
      }
      return undefined
    }
    await expect(signIn(sam)).rejects.toMatchObject({
      message: SIGN_IN_ERRORS.invalidAnswer
    })
  })

  it('refuse a wrong password', async () => {
    await registerAccount(sam)
    await expect(signIn({ ...sam, password: 'wrong' })).rejects.toMatchObject({
      status: 401
    })
  })
})

describe('accounts that still use a password', () => {
  beforeEach(() => {
    server.addPasswordAccount('sam', {
      password: PASSWORD,
      wrappedMk: 'made before'
    })
  })

  it('switch, and never send the password again', async () => {
    const { loginData, uek, needsSwitch } = await signIn(sam)
    expect(needsSwitch).toBe(true)
    await switchToLoginKey(sam, loginData.token, deriveLoginKey(uek))

    server.requests = []
    expect((await signIn(sam)).needsSwitch).toBe(false)
    expect(server.received(PASSWORD)).toBe(false)
  })

  it('send nothing over an unencrypted connection', async () => {
    await setApiUrl('http://nas.example:3500')
    await expect(signIn(sam)).rejects.toMatchObject({
      message: SIGN_IN_ERRORS.insecureConnection
    })
    expect(server.received(PASSWORD)).toBe(false)
  })

  it('use the login key if another device switched them meanwhile', async () => {
    const account = server.accounts.get('sam')!
    const authKey = await loginKeyFor(PASSWORD, account.kdfSalt)
    server.override = (_path, body) => {
      if (body.password) {
        delete account.password
        account.authKey = authKey
      }
      return undefined
    }
    expect((await signIn(sam)).needsSwitch).toBe(false)
  })

  it('pass on a conflict that is not about the login key', async () => {
    server.override = (path) =>
      path === '/auth/login'
        ? { status: 409, body: { error: 'Try again' } }
        : undefined
    await expect(signIn(sam)).rejects.toMatchObject({
      status: 409,
      message: 'Try again'
    })
  })

  it.each([
    ['is lost', () => 'offline' as const],
    ['is an error', () => ({ status: 503, body: { error: 'busy' } })]
  ])('are not taken for switched when the answer %s', async (_name, reply) => {
    const { loginData } = await signIn(sam)
    server.override = (path) => (path === '/auth/upgrade' ? reply() : undefined)
    await switchToLoginKey(sam, loginData.token, 'key')

    server.override = () => undefined
    expect((await signIn(sam)).needsSwitch).toBe(true)
  })
})

describe('a server that asks for the password of an account with a login key', () => {
  const pretendOldAccount = () => {
    server.override = (path) =>
      path === '/auth/prelogin'
        ? { status: 200, body: { auth_scheme: 1, salt: null } }
        : undefined
  }

  it.each(['registered', 'signed in', 'was switched'])(
    'gets nothing once the account %s here, also after a logout',
    async (how) => {
      if (how === 'was switched') {
        server.addPasswordAccount('sam', {
          password: PASSWORD,
          wrappedMk: 'made before'
        })
        const { loginData, uek } = await signIn(sam)
        await switchToLoginKey(sam, loginData.token, deriveLoginKey(uek))
      } else {
        await registerAccount(sam)
      }
      if (how === 'signed in') {
        // As on a second device, which did not see the registration
        await chrome.storage.local.remove(
          Object.keys(getChromeStorageSnapshot())
        )
        await signIn(sam)
      }
      await clearVaultStorage()

      pretendOldAccount()
      server.requests = []
      await expect(signIn(sam)).rejects.toMatchObject({
        message: SIGN_IN_ERRORS.passwordRequested
      })
      expect(server.received(PASSWORD)).toBe(false)
    }
  )

  it('is recognised whatever way its address is written', async () => {
    await setApiUrl('https://vault.example/api')
    await registerAccount(sam)
    pretendOldAccount()
    await setApiUrl('https://VAULT.example:443/api/')
    await expect(signIn(sam)).rejects.toMatchObject({
      message: SIGN_IN_ERRORS.passwordRequested
    })
  })

  it('is not confused with another server that has the same login', async () => {
    await registerAccount(sam)
    await setApiUrl('https://other.example')
    server.accounts.clear()
    server.addPasswordAccount('sam', { password: PASSWORD })
    expect((await signIn(sam)).needsSwitch).toBe(true)
  })

  it('leaves no readable login on the device', async () => {
    seedChromeStorage({ [STORAGE_KEYS.API_URL]: 'https://vault.example' })
    await registerAccount({ ...sam, login: 'sam@example.com' })
    expect(JSON.stringify(getChromeStorageSnapshot())).not.toContain('sam')
  })
})

describe('servers that cannot be used', () => {
  it('asks to update a server without login keys', async () => {
    server.override = (path) =>
      path === '/auth/prelogin' ? { status: 404 } : undefined
    for (const attempt of [signIn(sam), registerAccount(sam)]) {
      await expect(attempt).rejects.toMatchObject({
        message: SIGN_IN_ERRORS.serverTooOld
      })
    }
    expect(server.received(PASSWORD)).toBe(false)
  })

  it.each([
    ['no answer', null],
    ['an unknown scheme', { auth_scheme: 3, salt: btoa('s'.repeat(32)) }],
    ['no salt', { auth_scheme: 2, salt: null }],
    ['a short salt', { auth_scheme: 2, salt: btoa('short') }],
    ['a salt that is not base64', { auth_scheme: 2, salt: '%%%' }]
  ])('refuses %s', async (_name, body) => {
    server.override = () => ({ status: 200, body })
    await expect(signIn(sam)).rejects.toMatchObject({
      message: SIGN_IN_ERRORS.invalidAnswer
    })
    expect(server.paths()).toEqual(['/auth/prelogin'])
  })
})
