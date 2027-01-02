// Deleting an account, and managing its active sessions
import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import {
  expireDbSession,
  getJwtId,
  signExpiredAccessToken
} from '../../helpers/auth'
import {
  newHkdfSalt,
  newKdfSalt,
  randomLoginKey,
  randomWrappedMk
} from '../../helpers/login-key-client'
import { createTestDatabase } from '../../helpers/setup'
import { makeBookmarkCreatePayload } from '../../helpers/utils'

const { db, sqlite } = createTestDatabase()
mock.module('../../../src/database/db', () => ({ db }))

const { app } = await import('../../../src/app')
const { upsertManifest } = await import('../../../src/services/vault.service')
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')
const vaultRepository =
  await import('../../../src/repositories/vault.repository')
const { createBookmark } =
  await import('../../../src/repositories/bookmark.repository')
const { createTag } = await import('../../../src/repositories/tag.repository')
const { createBookmarkTagLink } =
  await import('../../../src/repositories/bookmark-tag.repository')
const { setDevicePin } =
  await import('../../../src/repositories/device-pin.repository')
const sessionRepository =
  await import('../../../src/repositories/session.repository')
const { createSession } = sessionRepository

const FIREFOX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0'
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36'

async function rawRequest(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  userAgent = FIREFOX
) {
  const res = await app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': userAgent,
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  return { status: res.status, body: (await res.json()) as any }
}
const request: typeof rawRequest = (...args) => {
  clearRateLimits()
  return rawRequest(...args)
}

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

const login = async (
  account: { login: string; authKey: string },
  ua = FIREFOX
) =>
  (
    await request(
      'POST',
      '/auth/login',
      undefined,
      { login: account.login, auth_key: account.authKey },
      ua
    )
  ).body.token as string

/** An account with at least one row in every table that holds user data */
async function createAccount(name: string) {
  const authKey = randomLoginKey()
  const registered = await request('POST', '/auth/register', undefined, {
    login: name,
    auth_key: authKey,
    kdf_salt: newKdfSalt(),
    hkdf_salt: newHkdfSalt()
  })
  const token = await login({ login: name, authKey })
  const wrappedMk = randomWrappedMk()
  await request('POST', '/user/wmk', token, { wrapped_mk: wrappedMk })
  const { body: vault } = await request('GET', '/vault', token)
  const { body: first } = await request('PUT', '/vault/manifest', token, {
    version: 1,
    nonce: btoa('n'.repeat(24)),
    ciphertext: btoa(`manifest of ${name}`)
  })
  // Through the service: request() sends no If-Match. Fills the history
  await upsertManifest(
    registered.body.user_id,
    {
      version: 2,
      nonce: btoa('n'.repeat(24)),
      ciphertext: btoa(`second manifest of ${name}`)
    },
    first.etag
  )
  const nonce = btoa('n'.repeat(24))
  const item = `bm_${name}`
  const tag = `tag_${name}`
  const created = [
    await request('POST', '/bookmarks', token, makeBookmarkCreatePayload(item)),
    await request('POST', '/tags', token, {
      tag_id: tag,
      nonce_content: nonce,
      ciphertext_content: btoa('tag'),
      size: 27,
      created_at: 1,
      updated_at: 1
    }),
    await request('POST', '/bookmark-tags', token, {
      item_id: item,
      tag_id: tag,
      created_at: 1
    })
  ]
  expect(created.map(({ status }) => status)).toEqual([201, 201, 201])
  const pin = { proof: randomLoginKey(), share: randomLoginKey() }
  await request('PUT', `/pin/pin_of_${name}_12345678`, token, pin)
  return {
    login: name,
    authKey,
    token,
    wrappedMk,
    userId: registered.body.user_id as string,
    vaultId: vault.vault_id as string
  }
}

const deleteAccount = ({ token, authKey }: Account, key = authKey) =>
  request('POST', '/auth/delete', token, { auth_key: key })

let alice: Account
let bob: Account
beforeEach(async () => {
  for (const table of tables) sqlite.run(`DELETE FROM ${table}`)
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

    expect(await deleteAccount(alice)).toEqual({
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
    expect((await request('GET', '/vault/manifest', bob.token)).status).toBe(
      200
    )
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
    for (const key of [randomLoginKey(), bob.authKey]) {
      expect((await deleteAccount(alice, key)).status).toBe(403)
    }
    expect(dump()).toEqual(before)
  })

  it('does not accept a password, nor a session alone', async () => {
    const before = dump()
    for (const body of [{}, { password: 'AliceSecure123!' }]) {
      const res = await request('POST', '/auth/delete', alice.token, body)
      expect(res.status).toBe(400)
    }
    const { status } = await request('POST', '/auth/delete', undefined, {
      auth_key: alice.authKey
    })
    expect(status).toBe(401)
    expect(dump()).toEqual(before)
  })

  it('asks accounts that still use a password to be switched first', async () => {
    const carol = { login: 'carol', password: 'CarolSecure123!' }
    await request('POST', '/auth/register', undefined, carol)
    const { body } = await request('POST', '/auth/login', undefined, carol)
    const res = await request('POST', '/auth/delete', body.token, {
      auth_key: randomLoginKey()
    })
    expect(res.status).toBe(409)
    expect(dump().users).toHaveLength(3)
  })

  // The user row goes first and the marker is written last
  it.each([
    ['DELETE', 'sessions'],
    ['INSERT', 'deleted_accounts']
  ])('deletes nothing if %s on %s fails', async (action, table) => {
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
    expect(dump()).toEqual(before)
    expect((await request('GET', '/vault', alice.token)).status).toBe(200)
  })

  it('limits attempts, together with password changes', async () => {
    clearRateLimits()
    const wrong = { auth_key: randomLoginKey() }
    for (let i = 0; i < 5; i++) {
      const path = i % 2 ? '/auth/delete' : '/auth/password'
      await rawRequest('POST', path, alice.token, wrong)
    }
    const key = { auth_key: alice.authKey }
    const res = await rawRequest('POST', '/auth/delete', alice.token, key)
    expect(res.status).toBe(429)
    expect(
      (await rawRequest('POST', '/auth/delete', bob.token, wrong)).status
    ).toBe(403)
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
      await request('GET', '/vault', other),
      await request('PUT', '/vault/manifest', other, manifest),
      await request('POST', '/user/wmk', other, {
        wrapped_mk: alice.wrappedMk
      }),
      await request('POST', '/auth/refresh', other),
      await request('POST', '/auth/refresh', unusedForMonths),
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
      await request('POST', '/auth/login', undefined, {
        login: alice.login,
        auth_key: alice.authKey
      })
    ).toMatchObject({ status: 401, body: { error: 'Invalid credentials' } })
    expect(dump()).toEqual(after)
  })

  it('frees the login for a new, separate account', async () => {
    await deleteAccount(alice)
    const again = await createAccount('alice')
    expect(again.userId).not.toBe(alice.userId)
    expect((await request('GET', '/vault', alice.token)).body.code).toBe(
      'account_deleted'
    )
  })

  it('writes nothing for requests that were already past the session check', async () => {
    const stored = (await vaultRepository.findVaultByUserId(alice.userId))!
    await deleteAccount(alice)
    const after = dump()

    const { userId, vaultId } = alice
    const saveManifest = () =>
      vaultRepository.saveManifest(userId, 'vlt_new', () => ({
        etag: 'e',
        version: 1,
        nonce: Buffer.alloc(24),
        ciphertext: Buffer.alloc(1),
        size: 1,
        updatedAt: 1
      }))
    expect(saveManifest).toThrow()
    expect(() =>
      setDevicePin({
        userId,
        pinId: 'pin_of_alice_12345678',
        proof: randomLoginKey(),
        share: Buffer.alloc(32)
      })
    ).toThrow()
    expect(() => vaultRepository.findOrCreateVault(userId, 'vlt_new')).toThrow()

    const item = {
      vaultId: stored.vaultId,
      nonceContent: Buffer.alloc(24),
      ciphertextContent: Buffer.alloc(1),
      etag: 'e',
      size: 1,
      createdAt: 1,
      updatedAt: 1
    }
    const wrap = { nonceWrap: Buffer.alloc(24), dekWrapped: Buffer.alloc(32) }
    await expect(
      createBookmark({ itemId: 'late', ...item, ...wrap })
    ).rejects.toThrow('Vault not found')
    await expect(createTag({ tagId: 'late', ...item })).rejects.toThrow(
      'Vault not found'
    )
    await expect(
      createBookmarkTagLink({ vaultId, itemId: 'i', tagId: 't', createdAt: 1 })
    ).rejects.toThrow('Vault not found')
    const session = {
      sessionId: 's_late',
      userId,
      jwtId: 'jti_late',
      expiresAt: Date.now() + 1000,
      createdAt: 1
    }
    expect(createSession(session, 'any hash')).toBe(false)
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
      expect(await request(method, path, alice.token)).toEqual({
        status: 401,
        body: { error: 'Invalid session' }
      })
    }
  })
})

describe('active sessions', () => {
  const list = async (token: string) =>
    (await request('GET', '/auth/sessions', token)).body.sessions as any[]
  /** Ends one session, or all others */
  const end = (token: string, id?: string, authKey = alice.authKey) =>
    request('POST', '/auth/sessions/end', token, {
      auth_key: authKey,
      ...(id === undefined ? { all_others: true } : { session_id: id })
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
    await request('POST', '/auth/logout', loggedOut)
    expireDbSession(sqlite, getJwtId(expired))
    expect(await list(alice.token)).toHaveLength(1)
    expect(await request('POST', '/auth/refresh', expired)).toMatchObject({
      status: 401,
      body: { code: 'session_expired' }
    })
  })

  it('ends one, which is then refused everywhere', async () => {
    const other = await login(alice, CHROME)
    const third = await login(alice)
    const { id } = (await list(alice.token)).find((s) => s.browser === 'Chrome')

    expect(await end(alice.token, id)).toEqual({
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
      expect(await request(method, path, other)).toMatchObject(refused)
    }
    for (const token of [alice.token, third, bob.token]) {
      expect((await request('GET', '/vault', token)).status).toBe(200)
    }
    // Ended already
    expect(await end(alice.token, id)).toEqual({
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
      { auth_key: alice.authKey },
      { auth_key: alice.authKey, all_others: false },
      { auth_key: alice.authKey, all_others: true, session_id: id },
      { auth_key: alice.authKey, session_id: '' }
    ]) {
      const { status } = await request(
        'POST',
        '/auth/sessions/end',
        alice.token,
        body
      )
      expect(status).toBe(400)
    }
    expect((await request('GET', '/vault', other)).status).toBe(200)
  })

  it('refuses earlier extensions, and not with a 404 or 401', async () => {
    const other = await login(alice, CHROME)
    const { id } = (await list(alice.token)).find((s) => s.browser === 'Chrome')
    for (const path of ['', `/${id}`, '/s_unknown']) {
      const answer = await request(
        'DELETE',
        `/auth/sessions${path}`,
        alice.token
      )
      expect(answer.status).toBe(403)
      expect(answer.body.error).toContain('Update the extension')
    }
    expect((await request('GET', '/vault', other)).status).toBe(200)
  })

  it('asks accounts that still use a password to sign in again', async () => {
    sqlite.run('UPDATE users SET auth_scheme = 1 WHERE user_id = ?', [
      alice.userId
    ])
    expect((await end(alice.token)).status).toBe(409)
  })

  it('limits the attempts of a session', async () => {
    clearRateLimits()
    const statuses = []
    for (let i = 0; i < 6; i++) {
      const { status } = await rawRequest(
        'POST',
        '/auth/sessions/end',
        alice.token,
        { auth_key: randomLoginKey(), all_others: true }
      )
      statuses.push(status)
    }
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429])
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

    await request('POST', '/auth/logout', alice.token)
    expect(revoke(auth_hash)).toBeUndefined()
    expect((await request('GET', '/vault', other)).status).toBe(200)
  })

  it('ends all others', async () => {
    const others = [await login(alice), await login(alice, CHROME)]
    expect(await end(alice.token)).toEqual({ status: 200, body: { ended: 2 } })
    for (const token of others) {
      expect(await request('GET', '/vault', token)).toMatchObject(refused)
      expect(await request('POST', '/auth/refresh', token)).toMatchObject(
        refused
      )
    }
    expect(await list(alice.token)).toMatchObject([{ current: true }])
    expect(await list(bob.token)).toHaveLength(1)
    expect(await end(alice.token)).toMatchObject({ body: { ended: 0 } })
  })

  it('never ends the session of someone else', async () => {
    const [bobs] = await list(bob.token)
    const unknown = await end(alice.token, 's_unknown')
    expect(unknown).toEqual({ status: 200, body: { ended: 0 } })
    expect(await end(alice.token, bobs.id)).toEqual(unknown)
    expect(await end(alice.token, getJwtId(bob.token))).toEqual(unknown)
    expect((await request('GET', '/vault', bob.token)).status).toBe(200)
  })

  it('leaves the current one to the logout', async () => {
    const [current] = await list(alice.token)
    expect((await end(alice.token, current.id)).status).toBe(409)
    expect(await list(alice.token)).toHaveLength(1)
  })

  it('requires a session', async () => {
    const ended = await login(alice)
    await request('POST', '/auth/logout', ended)
    for (const token of [undefined, 'nonsense', ended]) {
      expect((await request('GET', '/auth/sessions', token)).status).toBe(401)
      expect((await request('DELETE', '/auth/sessions', token)).status).toBe(
        401
      )
      expect((await end(token as string)).status).toBe(401)
    }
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
    await request('POST', '/auth/refresh', alice.token)
    const [session] = await list(alice.token)
    expect(session).toMatchObject({ browser: 'Firefox', os: 'Linux' })
    expect(session.last_used_at).toBeGreaterThanOrEqual(before)
  })

  it('says why if the session ends in the middle of a refresh', async () => {
    const { findSessionByJwtId } = sessionRepository
    let reads = 0
    const spy = spyOn(
      sessionRepository,
      'findSessionByJwtId'
    ).mockImplementation(async (jwtId) => {
      // The first read is the auth check, which still passes
      if (++reads === 2) {
        sqlite.run('UPDATE sessions SET revoked_at = ?', [Date.now()])
      }
      return findSessionByJwtId(jwtId)
    })
    try {
      expect(await request('POST', '/auth/refresh', alice.token)).toMatchObject(
        {
          status: 401,
          body: { code: 'session_revoked' }
        }
      )
      expect(reads).toBe(3)
    } finally {
      spy.mockRestore()
    }
  })

  it('tells a device with an expired access token to refresh it', async () => {
    const expired = await signExpiredAccessToken(
      alice.userId,
      getJwtId(alice.token)
    )
    expect(await request('GET', '/vault', expired)).toMatchObject({
      status: 401,
      body: { code: 'token_invalid' }
    })
    expect((await request('POST', '/auth/refresh', expired)).status).toBe(200)
  })

  it('a password change leaves only the new session in the list', async () => {
    await login(alice, CHROME)
    const { body } = await request('POST', '/auth/password', alice.token, {
      auth_key: alice.authKey,
      new_auth_key: randomLoginKey(),
      new_kdf_salt: newKdfSalt(),
      wrapped_mk: randomWrappedMk()
    })
    expect(await list(body.token)).toMatchObject([
      { current: true, browser: 'Firefox', os: 'Linux' }
    ])
  })
})
