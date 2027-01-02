// Deleting an account, and managing its active sessions
import {
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn
} from 'bun:test'
import { clearRateLimits } from '../../../src/middleware/rate-limit.middleware'
import { setDevicePin } from '../../../src/repositories/device-pin.repository'
import * as sessionRepository from '../../../src/repositories/session.repository'
import * as vaultRepository from '../../../src/repositories/vault.repository'
import { addPasswordAccount, signIn, signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { catchErrors } from '../../helpers/console'
import {
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { manifestBody, saveManifest } from '../../helpers/manifest'
import {
  getJwtId,
  setSessionExpiry,
  signExpiredAccessToken
} from '../../helpers/sessions'

const FIREFOX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0'
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36'

const api = createTestApi()
const { sqlite } = api

const tables = sqlite
  .query<{ name: string }, []>(
    `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'`
  )
  .all()
  .map(({ name }) => name)
const dump = () =>
  Object.fromEntries(
    tables.map((table) => [
      table,
      sqlite.query(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<
        string,
        unknown
      >[]
    ])
  )

type Account = Awaited<ReturnType<typeof createAccount>>

const login = (account: Account, userAgent = FIREFOX) =>
  signIn(api, account, { userAgent })

/** An account with at least one row in every table that holds user data */
async function createAccount(name: string) {
  const account = await signUp(api, name, { userAgent: FIREFOX })
  const { token } = account
  const wrappedMk = randomWrappedMk()
  await api.request('POST', '/user/wmk', {
    token,
    body: { wrapped_mk: wrappedMk }
  })
  const first = await saveManifest(api, token, manifestBody(1, name))
  // Fills the history
  await saveManifest(api, token, manifestBody(2, name), first.body.etag)
  const vaultId = first.body.vault_id as string
  // Unused tables, which an account may have rows in all the same
  sqlite.run(
    `INSERT INTO bookmarks (item_id, vault_id, nonce_content, ciphertext_content,
       nonce_wrap, dek_wrapped, etag, size, created_at, updated_at)
     VALUES (?, ?, x'00', x'00', x'00', x'00', 'e', 1, 1, 1)`,
    [`bm_${name}`, vaultId]
  )
  sqlite.run(
    `INSERT INTO tags (tag_id, vault_id, nonce_content, ciphertext_content, etag,
       size, created_at, updated_at) VALUES (?, ?, x'00', x'00', 'e', 1, 1, 1)`,
    [`tag_${name}`, vaultId]
  )
  sqlite.run(
    `INSERT INTO bookmark_tags (vault_id, item_id, tag_id, created_at)
     VALUES (?, ?, ?, 1)`,
    [vaultId, `bm_${name}`, `tag_${name}`]
  )
  const pin = { proof: randomLoginKey(), share: randomLoginKey() }
  await api.request('PUT', `/pin/pin_of_${name}_12345678`, { token, body: pin })
  return { ...account, wrappedMk, vaultId }
}

const deleteAccount = ({ token, loginKey }: Account, key = loginKey) =>
  api.request('POST', '/auth/delete', { token, body: { auth_key: key } })

let alice: Account
let bob: Account
beforeEach(async () => {
  api.reset()
  alice = await createAccount('alice')
  bob = await createAccount('bob')
})

describe('POST /auth/delete', () => {
  it('leaves nothing but the random user ID, and other users untouched', async () => {
    await login(alice, CHROME)
    const before = dump()
    // So that this test fails when a new table is not filled above
    for (const table of tables) {
      if (table === 'deleted_accounts' || table === 'server_secrets') continue
      expect([table, before[table].length >= 2]).toEqual([table, true])
    }

    expect(await deleteAccount(alice)).toMatchObject({
      status: 200,
      body: { ok: true }
    })

    const after = dump()
    const { deleted_accounts, ...rest } = after
    expect(deleted_accounts).toEqual([
      { user_id: alice.userId, deleted_at: expect.any(Number) }
    ])
    const isAlices = (row: Record<string, unknown>) =>
      row.user_id === alice.userId || row.vault_id === alice.vaultId
    for (const [table, rows] of Object.entries(rest)) {
      expect([table, rows]).toEqual([
        table,
        before[table].filter((row) => !isAlices(row))
      ])
    }
    expect(
      (await api.request('GET', '/vault/manifest', { token: bob.token })).status
    ).toBe(200)
  })

  it('deletes all vaults, as nothing in the database prevents several', async () => {
    sqlite.run(`INSERT INTO vaults (vault_id, user_id) VALUES ('second', ?)`, [
      alice.userId
    ])
    sqlite.run(
      `INSERT INTO manifests (vault_id, etag, version, nonce, ciphertext, size)
       VALUES ('second', 'e', 1, x'00', x'00', 1)`
    )
    await deleteAccount(alice)
    const { vaults, manifests } = dump()
    expect(vaults.map((row) => row.vault_id)).toEqual([bob.vaultId])
    expect(manifests.map((row) => row.vault_id)).toEqual([bob.vaultId])
  })

  it('changes nothing with a wrong key, or the key of someone else', async () => {
    const before = dump()
    for (const key of [randomLoginKey(), bob.loginKey]) {
      expect((await deleteAccount(alice, key)).status).toBe(403)
    }
    expect(dump()).toEqual(before)
  })

  it('does not accept a password, nor a session alone', async () => {
    const before = dump()
    for (const body of [{}, { password: 'AliceSecure123!' }]) {
      const res = await api.request('POST', '/auth/delete', {
        token: alice.token,
        body
      })
      expect(res.status).toBe(400)
    }
    const { status } = await api.request('POST', '/auth/delete', {
      body: {
        auth_key: alice.loginKey
      }
    })
    expect(status).toBe(401)
    expect(dump()).toEqual(before)
  })

  it('asks accounts that still use a password to be switched first', async () => {
    const carol = { login: 'carol', password: 'CarolSecure123!' }
    await addPasswordAccount(api, carol)
    const { body } = await api.request('POST', '/auth/login', { body: carol })
    const res = await api.request('POST', '/auth/delete', {
      token: body.token,
      body: {
        auth_key: randomLoginKey()
      }
    })
    expect(res.status).toBe(409)
    expect(dump().users).toHaveLength(3)
  })

  // The user row goes first and the marker is written last
  it.each([
    ['DELETE', 'sessions'],
    ['INSERT', 'deleted_accounts']
  ])('deletes nothing if %s on %s fails', async (action, table) => {
    const errors = catchErrors()
    const before = dump()
    sqlite.run(
      `CREATE TRIGGER fail BEFORE ${action} ON ${table}
       BEGIN SELECT RAISE(ABORT, 'disk error'); END`
    )
    try {
      expect((await deleteAccount(alice)).status).toBe(500)
    } finally {
      sqlite.run('DROP TRIGGER fail')
    }
    expect(errors).toEqual(['Account deletion error: disk error'])
    expect(dump()).toEqual(before)
    expect(
      (await api.request('GET', '/vault', { token: alice.token })).status
    ).toBe(200)
  })

  it('tells devices that are still signed in, and lets none of them back in', async () => {
    const other = await login(alice)
    const unusedForMonths = await signExpiredAccessToken(
      alice.userId,
      getJwtId(other),
      200 * 24 * 3600
    )
    await deleteAccount(alice)
    const after = dump()

    const manifest = { version: 1, nonce: btoa('n'), ciphertext: btoa('c') }
    const answers = [
      await api.request('GET', '/vault', { token: other }),
      await api.request('PUT', '/vault/manifest', {
        token: other,
        body: manifest
      }),
      await api.request('POST', '/user/wmk', {
        token: other,
        body: {
          wrapped_mk: alice.wrappedMk
        }
      }),
      await api.request('POST', '/auth/refresh', { token: other }),
      await api.request('POST', '/auth/refresh', { token: unusedForMonths }),
      // After a lost answer
      await deleteAccount(alice)
    ]
    for (const answer of answers) {
      expect(answer).toMatchObject({
        status: 401,
        body: { code: 'account_deleted' }
      })
    }
    expect(
      await api.request('POST', '/auth/login', {
        body: {
          login: alice.login,
          auth_key: alice.loginKey
        }
      })
    ).toMatchObject({ status: 401, body: { error: 'Invalid credentials' } })
    expect(dump()).toEqual(after)
  })

  it('frees the login for a new, separate account', async () => {
    await deleteAccount(alice)
    const again = await createAccount('alice')
    expect(again.userId).not.toBe(alice.userId)
    expect(
      (await api.request('GET', '/vault', { token: alice.token })).body.code
    ).toBe('account_deleted')
  })

  it('writes nothing for requests that were already past the session check', async () => {
    await deleteAccount(alice)
    const after = dump()

    const { userId } = alice
    const save = () =>
      vaultRepository.saveManifest(userId, 'vlt_new', () => ({
        etag: 'e',
        version: 1,
        nonce: Buffer.alloc(24),
        ciphertext: Buffer.alloc(1),
        size: 1,
        updatedAt: 1
      }))
    expect(save).toThrow()
    expect(() =>
      setDevicePin({
        userId,
        pinId: 'pin_of_alice_12345678',
        proof: randomLoginKey(),
        share: Buffer.alloc(32)
      })
    ).toThrow()
    expect(() => vaultRepository.findOrCreateVault(userId, 'vlt_new')).toThrow()

    const session = {
      sessionId: 's_late',
      userId,
      jwtId: 'jti_late',
      expiresAt: Date.now() + 1000,
      createdAt: 1
    }
    expect(sessionRepository.createSession(session, 'any hash')).toBe(false)
    expect(dump()).toEqual(after)
  })
})

describe('an account that is missing but was not deleted', () => {
  it('does not make devices erase their copy', async () => {
    // As after starting the server with an empty or older database
    sqlite.run('DELETE FROM sessions')
    sqlite.run('DELETE FROM users')
    for (const [method, path] of [
      ['GET', '/vault'],
      ['POST', '/auth/refresh']
    ]) {
      const res = await api.request(method, path, { token: alice.token })
      expect(res.status).toBe(401)
      // Without a code, which could tell them to
      expect(res.body).toEqual({ error: 'Invalid session' })
    }
  })
})

describe('active sessions', () => {
  const list = async (token: string) =>
    (await api.request('GET', '/auth/sessions', { token })).body
      .sessions as any[]
  /** Ends one session, or all others */
  const end = (token: string, id?: string, loginKey = alice.loginKey) =>
    api.request('POST', '/auth/sessions/end', {
      token,
      body: {
        auth_key: loginKey,
        ...(id === undefined ? { all_others: true } : { session_id: id })
      }
    })
  const refused = {
    status: 401,
    body: { code: 'session_revoked' }
  }

  it('lists only your own, with the current one marked', async () => {
    const chrome = await login(alice, CHROME)
    const sessions = await list(chrome)
    expect(sessions).toHaveLength(2)
    expect(sessions).toContainEqual({
      id: expect.stringMatching(/^s_/),
      current: true,
      browser: 'Chrome',
      os: 'Windows',
      created_at: expect.any(Number),
      last_used_at: expect.any(Number)
    })
    expect(sessions.find((s) => !s.current)).toMatchObject({
      browser: 'Firefox',
      os: 'Linux'
    })

    // Nothing that a token is made of
    const text = JSON.stringify(sessions)
    for (const token of [alice.token, chrome]) {
      expect(text).not.toContain(getJwtId(token))
    }
  })

  it('lists the last used one first', async () => {
    const start = Date.now()
    const at = (hour: number) =>
      setSystemTime(new Date(start + hour * 3_600_000))
    at(1)
    await login(alice, CHROME)
    at(2)
    const third = await login(alice, 'curl/8')
    // From before it was recorded: when it began counts instead
    sqlite.run('UPDATE sessions SET last_used_at = NULL WHERE jwt_id = ?', [
      getJwtId(third)
    ])
    at(3)
    const first = await api.request('POST', '/auth/refresh', {
      token: alice.token,
      userAgent: FIREFOX
    })
    const browsers = async (token: string) =>
      (await list(token)).map(({ browser }) => browser)
    expect(await browsers(first.body.token)).toEqual([
      'Firefox',
      null,
      'Chrome'
    ])
  })

  it('stores neither the user agent nor an address', async () => {
    const columns = sqlite
      .query<{ name: string }, []>(`PRAGMA table_info(sessions)`)
      .all()
    expect(columns.map(({ name }) => name)).toEqual([
      'session_id',
      'user_id',
      'jwt_id',
      'expires_at',
      'created_at',
      'revoked_at',
      'browser',
      'os',
      'last_used_at'
    ])
    await login(alice, 'Some tool/1.0 (secret)')
    expect(JSON.stringify(dump().sessions)).not.toContain('secret')
  })

  it('leaves out sessions that ended or expired', async () => {
    const loggedOut = await login(alice)
    const expired = await login(alice)
    await api.request('POST', '/auth/logout', { token: loggedOut })
    setSessionExpiry(sqlite, expired, Date.now() - 1000)
    expect(await list(alice.token)).toHaveLength(1)
    expect(
      await api.request('POST', '/auth/refresh', { token: expired })
    ).toMatchObject({
      status: 401,
      body: { code: 'session_expired' }
    })
  })

  it('ends one, which is then refused everywhere', async () => {
    const other = await login(alice, CHROME)
    const third = await login(alice)
    const { id } = (await list(alice.token)).find((s) => s.browser === 'Chrome')

    expect(await end(alice.token, id)).toMatchObject({
      status: 200,
      body: { ended: 1 }
    })
    for (const [method, path] of [
      ['GET', '/vault/manifest'],
      ['PUT', '/vault/manifest'],
      ['GET', '/auth/session'],
      ['POST', '/auth/refresh'],
      ['POST', '/auth/logout']
    ]) {
      expect(await api.request(method, path, { token: other })).toMatchObject(
        refused
      )
    }
    for (const token of [alice.token, third, bob.token]) {
      expect((await api.request('GET', '/vault', { token })).status).toBe(200)
    }
    // Ended already
    expect(await end(alice.token, id)).toMatchObject({
      status: 200,
      body: { ended: 0 }
    })
  })

  it('needs the login key to end others', async () => {
    const other = await login(alice, CHROME)
    const { id } = (await list(alice.token)).find((s) => s.browser === 'Chrome')
    for (const target of [id, undefined]) {
      const wrong = await end(alice.token, target, randomLoginKey())
      expect(wrong.status).toBe(403)
    }
    for (const body of [
      {},
      { session_id: id },
      { all_others: true },
      // Which one is meant must be clear
      { auth_key: alice.loginKey },
      { auth_key: alice.loginKey, all_others: false },
      { auth_key: alice.loginKey, all_others: true, session_id: id },
      { auth_key: alice.loginKey, session_id: '' }
    ]) {
      // So that the limit per session does not answer instead
      clearRateLimits()
      const { status } = await api.request('POST', '/auth/sessions/end', {
        token: alice.token,
        body
      })
      expect(status).toBe(400)
    }
    expect((await api.request('GET', '/vault', { token: other })).status).toBe(
      200
    )
  })

  it('refuses earlier extensions, and not with a 404 or 401', async () => {
    const other = await login(alice, CHROME)
    const { id } = (await list(alice.token)).find((s) => s.browser === 'Chrome')
    for (const path of ['', `/${id}`, '/s_unknown']) {
      const answer = await api.request('DELETE', `/auth/sessions${path}`, {
        token: alice.token
      })
      expect(answer.status).toBe(403)
      expect(answer.body.error).toContain('Update the extension')
    }
    expect((await api.request('GET', '/vault', { token: other })).status).toBe(
      200
    )
  })

  it('asks accounts that still use a password to sign in again', async () => {
    sqlite.run('UPDATE users SET auth_scheme = 1 WHERE user_id = ?', [
      alice.userId
    ])
    expect((await end(alice.token)).status).toBe(409)
  })

  it('ends nothing if the password changed or the session ended meanwhile', async () => {
    const other = await login(alice, CHROME)
    const revoke = (authHash: string) =>
      sessionRepository.revokeOtherSessions(
        alice.userId,
        authHash,
        getJwtId(alice.token)
      )
    const { auth_hash } = sqlite
      .query<
        { auth_hash: string },
        [string]
      >('SELECT auth_hash FROM users WHERE user_id = ?')
      .get(alice.userId)!
    expect(revoke('another hash')).toBeUndefined()

    await api.request('POST', '/auth/logout', { token: alice.token })
    expect(revoke(auth_hash)).toBeUndefined()
    expect((await api.request('GET', '/vault', { token: other })).status).toBe(
      200
    )
  })

  it('ends all others', async () => {
    const others = [await login(alice), await login(alice, CHROME)]
    expect(await end(alice.token)).toMatchObject({
      status: 200,
      body: { ended: 2 }
    })
    for (const token of others) {
      expect(await api.request('GET', '/vault', { token })).toMatchObject(
        refused
      )
      expect(
        await api.request('POST', '/auth/refresh', { token })
      ).toMatchObject(refused)
    }
    expect(await list(alice.token)).toMatchObject([{ current: true }])
    expect(await list(bob.token)).toHaveLength(1)
    expect(await end(alice.token)).toMatchObject({ body: { ended: 0 } })
  })

  it('never ends the session of someone else', async () => {
    const [bobs] = await list(bob.token)
    for (const id of ['s_unknown', bobs.id, getJwtId(bob.token)]) {
      const res = await end(alice.token, id)
      expect([res.status, res.body]).toEqual([200, { ended: 0 }])
    }
    expect(
      (await api.request('GET', '/vault', { token: bob.token })).status
    ).toBe(200)
  })

  it('leaves the current one to the logout', async () => {
    const [current] = await list(alice.token)
    expect((await end(alice.token, current.id)).status).toBe(409)
    expect(await list(alice.token)).toHaveLength(1)
  })

  it('records when a session was last refreshed, and describes older ones then', async () => {
    sqlite.run(
      'UPDATE sessions SET browser = NULL, os = NULL, last_used_at = NULL'
    )
    expect(await list(alice.token)).toMatchObject([
      { browser: null, os: null, last_used_at: null }
    ])
    const before = Date.now()
    await api.request('POST', '/auth/refresh', {
      token: alice.token,
      userAgent: FIREFOX
    })
    const [session] = await list(alice.token)
    expect(session).toMatchObject({ browser: 'Firefox', os: 'Linux' })
    expect(session.last_used_at).toBeGreaterThanOrEqual(before)
  })

  it('says why if the session ends in the middle of a refresh', async () => {
    const { findSessionByJwtId } = sessionRepository
    let reads = 0
    spyOn(sessionRepository, 'findSessionByJwtId').mockImplementation(
      async (jwtId) => {
        // The first read is the auth check, which still passes
        if (++reads === 2) {
          sqlite.run('UPDATE sessions SET revoked_at = ?', [Date.now()])
        }
        return findSessionByJwtId(jwtId)
      }
    )
    expect(
      await api.request('POST', '/auth/refresh', { token: alice.token })
    ).toMatchObject(refused)
    expect(reads).toBe(3)
  })

  it('a password change leaves only the new session in the list', async () => {
    await login(alice, CHROME)
    const { body } = await api.request('POST', '/auth/password', {
      token: alice.token,
      userAgent: FIREFOX,
      body: {
        auth_key: alice.loginKey,
        new_auth_key: randomLoginKey(),
        new_kdf_salt: newKdfSalt(),
        wrapped_mk: randomWrappedMk()
      }
    })
    expect(await list(body.token)).toMatchObject([
      { current: true, browser: 'Firefox', os: 'Linux' }
    ])
  })
})
