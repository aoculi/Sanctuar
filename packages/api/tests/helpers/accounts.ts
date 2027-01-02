// Accounts to test with, made through the API where it is possible
import { expect } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { nanoid } from 'nanoid'
import { config } from '../../src/config'
import { hashPassword } from '../../src/libs/crypto'
import type { RequestOptions, TestApi } from './api'
import { deriveKeys, newAccount, wrapMasterKey } from './login-key-client'

type From = Pick<RequestOptions, 'address' | 'userAgent'>

/** A new account with a login key. Signing up also signs in */
export async function signUp(
  api: TestApi,
  login = 'alice',
  from: From = {},
  account = newAccount(login)
) {
  const { status, body } = await api.request('POST', '/auth/register', {
    body: account,
    ...from
  })
  expect(status).toBe(201)
  return {
    login,
    loginKey: account.auth_key,
    kdfSalt: account.kdf_salt,
    hkdfSalt: account.hkdf_salt,
    userId: body.user_id as string,
    token: body.token as string
  }
}

/** The same, with a real password and the vault key that it opens */
export async function signUpWithVaultKey(
  api: TestApi,
  login = 'alice',
  password = `password of ${login}`
) {
  const account = newAccount(login)
  const { uek, loginKey } = await deriveKeys(password, account.kdf_salt)
  const signedUp = await signUp(
    api,
    login,
    {},
    { ...account, auth_key: loginKey }
  )
  const masterKey = randomBytes(32)
  const wrappedMk = wrapMasterKey(masterKey, uek)
  const { status } = await api.request('POST', '/user/wmk', {
    token: signedUp.token,
    body: { wrapped_mk: wrappedMk }
  })
  expect(status).toBe(200)
  return { ...signedUp, password, uek, masterKey, wrappedMk }
}

/** Another session of an account. Returns its access token */
export async function signIn(
  api: TestApi,
  { login, loginKey }: { login: string; loginKey: string },
  from: From = {}
): Promise<string> {
  const { status, body } = await api.request('POST', '/auth/login', {
    body: { login, auth_key: loginKey },
    ...from
  })
  expect(status).toBe(200)
  return body.token
}

/**
 * An account from before login keys, which still logs in with its password. They
 * can no longer be made through the API.
 */
export async function addPasswordAccount(
  { sqlite }: Pick<TestApi, 'sqlite'>,
  { login, password }: { login: string; password: string }
): Promise<string> {
  const userId = `u_${nanoid(21)}`
  const { memoryCost, timeCost, parallelism } = config.argon2.kdf
  sqlite.run(
    `INSERT INTO users (user_id, login, auth_scheme, auth_hash, kdf_algo,
       kdf_salt, kdf_m, kdf_t, kdf_p, hkdf_salt, created_at, updated_at)
     VALUES (?, ?, 1, ?, 'argon2id', ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      login,
      await hashPassword(password),
      randomBytes(32),
      memoryCost,
      timeCost,
      parallelism,
      randomBytes(16),
      Date.now(),
      Date.now()
    ]
  )
  return userId
}
