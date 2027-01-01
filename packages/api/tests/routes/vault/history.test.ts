// Vault history: GET /vault/history, GET /vault/history/:version,
// GET /vault/lineage/:version, and what a stolen session can do to them
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime
} from 'bun:test'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import {
  deriveKeys,
  newHkdfSalt,
  newKdfSalt,
  unwrapMasterKey,
  wrapMasterKey
} from '../../helpers/login-key-client'
import { clearDatabase, createTestDatabase } from '../../helpers/setup'

const { db, sqlite } = createTestDatabase()
mock.module('../../../src/database/db', () => ({ db }))

const { app } = await import('../../../src/app')
const { config } = await import('../../../src/config')
const { upsertManifest } = await import('../../../src/services/vault.service')
const { clearRateLimits } =
  await import('../../../src/middleware/rate-limit.middleware')
const { MAX_VERSIONS } = await import('../../../src/libs/history-retention')

const HOUR = 3_600_000
const DAY = 24 * HOUR

async function request(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const response = await app.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  return {
    status: response.status,
    body: (text.startsWith('{') ? JSON.parse(text) : text) as any
  }
}

async function createAccount(login: string) {
  const hkdfSalt = newHkdfSalt()
  const kdfSalt = newKdfSalt()
  const { uek, loginKey } = await deriveKeys('password of ' + login, kdfSalt)
  const registered = await request('POST', '/auth/register', undefined, {
    login,
    auth_key: loginKey,
    kdf_salt: kdfSalt,
    hkdf_salt: hkdfSalt
  })
  const session = await request('POST', '/auth/login', undefined, {
    login,
    auth_key: loginKey
  })
  const masterKey = randomBytes(32)
  await request('POST', '/user/wmk', session.body.token, {
    wrapped_mk: wrapMasterKey(masterKey, uek)
  })
  return {
    userId: registered.body.user_id as string,
    token: session.body.token as string,
    loginKey,
    masterKey
  }
}

const b64 = (text: string) => Buffer.from(text).toString('base64')
const text = (base64: string) => Buffer.from(base64, 'base64').toString()
const input = (version: number, content: string) => ({
  version,
  nonce: randomBytes(24).toString('base64'),
  ciphertext: b64(content)
})

let alice: Awaited<ReturnType<typeof createAccount>>

/** Save over HTTP as a device does: on top of whatever is current */
async function put(token: string, content: string, body?: object) {
  const current = await request('GET', '/vault/manifest', token)
  const version = current.status === 404 ? 1 : current.body.version + 1
  return request(
    'PUT',
    '/vault/manifest',
    token,
    body ? { ...body, version } : input(version, content),
    { 'if-match': current.body.etag ?? '' }
  )
}

/** Save at a time of the simulated clock, without tokens that would expire */
function saver(userId: string) {
  let version = 0
  let etag: string | undefined
  return async (content: string, at: number) => {
    setSystemTime(new Date(at))
    const { output } = await upsertManifest(
      userId,
      input(++version, content),
      etag
    )
    etag = output.etag
  }
}

const contents = () =>
  sqlite
    .query<{ ciphertext: Uint8Array }, []>(
      'SELECT ciphertext FROM manifest_history ORDER BY version'
    )
    .all()
    .map((row) => Buffer.from(row.ciphertext).toString())

beforeEach(async () => {
  clearDatabase(sqlite)
  clearRateLimits()
  alice = await createAccount('alice')
})
afterEach(() => {
  setSystemTime()
  sqlite.run('DROP TRIGGER IF EXISTS fail')
})

describe('vault history', () => {
  it('lists replaced versions, newest first, and returns their content', async () => {
    expect((await request('GET', '/vault/history', alice.token)).body).toEqual({
      versions: []
    })
    const saved = []
    for (const content of ['one', 'two', 'three']) {
      saved.push((await put(alice.token, content)).body)
    }

    const list = await request('GET', '/vault/history', alice.token)
    expect(list.status).toBe(200)
    expect(list.body.versions).toEqual([
      {
        version: 2,
        etag: saved[1].etag,
        size: 3,
        created_at: saved[1].updated_at,
        replaced_at: saved[2].updated_at
      },
      {
        version: 1,
        etag: saved[0].etag,
        size: 3,
        created_at: saved[0].updated_at,
        replaced_at: saved[1].updated_at
      }
    ])

    const old = await request('GET', '/vault/history/1', alice.token)
    expect(old.status).toBe(200)
    expect(old.body).toMatchObject({ version: 1, etag: saved[0].etag })
    expect(text(old.body.ciphertext)).toBe('one')
    expect(Buffer.from(old.body.nonce, 'base64')).toHaveLength(24)
  })

  it('shows nobody else anything', async () => {
    await put(alice.token, 'one')
    await put(alice.token, 'two')
    const bob = await createAccount('bob')
    for (const token of [bob.token, undefined]) {
      const list = await request('GET', '/vault/history', token)
      expect(list.body.versions ?? []).toEqual([])
      const old = await request('GET', '/vault/history/1', token)
      expect(old.status).toBe(token ? 404 : 401)
      const lineage = await request('GET', '/vault/lineage/1', token)
      expect(lineage.body.etag ?? null).toBeNull()
    }
  })

  it('answers 404 to a version it does not have, or that is not a number', async () => {
    await put(alice.token, 'one')
    for (const version of ['1', '99', '0', 'x', '-1', '1.5', '9'.repeat(30)]) {
      const { status } = await request(
        'GET',
        `/vault/history/${version}`,
        alice.token
      )
      expect([version, status]).toEqual([version, 404])
    }
  })

  it('saves nothing if the history cannot be written', async () => {
    await put(alice.token, 'one')
    for (const table of ['manifest_history', 'manifest_lineage']) {
      sqlite.run(
        `CREATE TRIGGER fail BEFORE INSERT ON ${table}
         BEGIN SELECT RAISE(ABORT, 'disk error'); END`
      )
      expect((await put(alice.token, 'two')).status).toBe(500)
      sqlite.run('DROP TRIGGER fail')
    }
    const current = await request('GET', '/vault/manifest', alice.token)
    expect(text(current.body.ciphertext)).toBe('one')
    expect(contents()).toEqual([])
    expect((await put(alice.token, 'two')).status).toBe(200)
  })

  it('adds nothing for a save that is refused', async () => {
    await put(alice.token, 'one')
    const refused = await request(
      'PUT',
      '/vault/manifest',
      alice.token,
      input(2, 'two'),
      { 'if-match': 'other' }
    )
    expect(refused.status).toBe(409)
    expect(contents()).toEqual([])
  })

  it('still accepts saves after versions were put back by hand', async () => {
    for (const content of ['one', 'two', 'three'])
      await put(alice.token, content)
    sqlite.run('UPDATE manifests SET version = 1')
    expect((await put(alice.token, 'four')).status).toBe(200)
    expect((await put(alice.token, 'five')).status).toBe(200)
  })

  it('stays readable after a password change', async () => {
    // Like the extension: the manifest key comes from the master key only
    const seal = (content: string) => {
      const nonce = randomBytes(24)
      const cipher = createCipheriv(
        'aes-256-gcm',
        alice.masterKey,
        nonce.subarray(0, 12),
        { authTagLength: 16 }
      )
      const sealed = [cipher.update(content), cipher.final()]
      return {
        nonce: nonce.toString('base64'),
        ciphertext: Buffer.concat([...sealed, cipher.getAuthTag()]).toString(
          'base64'
        )
      }
    }
    await put(alice.token, '', seal('bookmarks'))
    await put(alice.token, '', seal('other bookmarks'))

    const newSalt = newKdfSalt()
    const next = await deriveKeys('new password', newSalt)
    const changed = await request('POST', '/auth/password', alice.token, {
      auth_key: alice.loginKey,
      new_auth_key: next.loginKey,
      new_kdf_salt: newSalt,
      wrapped_mk: wrapMasterKey(alice.masterKey, next.uek)
    })
    expect(changed.status).toBe(200)

    const key = unwrapMasterKey(changed.body.wrapped_mk, next.uek)
    const old = await request('GET', '/vault/history/1', changed.body.token)
    const bytes = Buffer.from(old.body.ciphertext, 'base64')
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(old.body.nonce, 'base64').subarray(0, 12),
      { authTagLength: 16 }
    )
    decipher.setAuthTag(bytes.subarray(-16))
    expect(
      decipher.update(bytes.subarray(0, -16)).toString() +
        decipher.final().toString()
    ).toBe('bookmarks')
  })
})

describe('vault history and a stolen session', () => {
  const ATTACK = Date.UTC(2027, 0, 20, 15, 30)

  it('keeps good versions while junk is saved for a month', async () => {
    const save = saver(alice.userId)
    for (let hour = 10 * 24; hour > 0; hour--) {
      await save(`good ${hour}`, ATTACK - hour * HOUR + 1)
    }
    // A flood, then junk at each hour, with more around it
    for (let i = 0; i < 300; i++) await save(`junk ${i}`, ATTACK + i * 1000)
    const goodLeft = () =>
      contents()
        .filter((content) => content.startsWith('good'))
        .map((content) => Number(content.slice(5)))
    expect(Math.min(...goodLeft())).toBe(1)

    for (let hour = 1; hour <= 30 * 24; hour++) {
      for (const offset of [-1, 0, 1]) {
        await save('junk', ATTACK + hour * HOUR - 30 * 60_000 + offset)
      }
      if (hour === 23) expect(Math.min(...goodLeft())).toBe(1)
      if (hour === 7 * 24) {
        expect(Math.min(...goodLeft())).toBeLessThanOrEqual(6)
      }
    }
    expect(Math.min(...goodLeft())).toBeLessThanOrEqual(24)
    expect(contents().length).toBeLessThanOrEqual(MAX_VERSIONS)
  }, 30_000)

  // Otherwise a thief could put junk in place for a moment at each full hour,
  // and the good version back, for days without anyone noticing. Or take the
  // vault back to an old state that every device would accept
  it('refuses an encrypted manifest that was saved before', async () => {
    const first = input(1, 'one')
    await put(alice.token, '', first)
    await put(alice.token, 'two')
    for (let i = 0; i < 20; i++) await put(alice.token, `junk ${i}`)
    // Its content is no longer kept, but it is still known
    sqlite.run('DELETE FROM manifest_history WHERE version = 1')

    expect((await put(alice.token, '', first)).status).toBe(400)
    const { body: current } = await request(
      'GET',
      '/vault/manifest',
      alice.token
    )
    const { nonce, ciphertext } = current
    expect((await put(alice.token, '', { nonce, ciphertext })).status).toBe(400)
    expect((await request('GET', '/vault/manifest', alice.token)).body).toEqual(
      current
    )

    // The same content with a new nonce is what a device saves
    expect((await put(alice.token, 'one')).status).toBe(200)
  })

  it('has no route that removes a version', async () => {
    await put(alice.token, 'one')
    await put(alice.token, 'two')
    for (const method of ['DELETE', 'PUT', 'POST', 'PATCH']) {
      for (const path of [
        '/vault/history',
        '/vault/history/1',
        '/vault/lineage/1',
        '/vault',
        '/vault/manifest'
      ]) {
        if (method === 'PUT' && path === '/vault/manifest') continue
        const { status } = await request(method, path, alice.token, {})
        expect([method, path, status]).toEqual([method, path, 404])
      }
    }
    expect(contents()).toEqual(['one'])
  })

  it('cannot use up the limits that its owner needs to get rid of it', async () => {
    const owner = await request('POST', '/auth/login', undefined, {
      login: 'alice',
      auth_key: alice.loginKey
    })
    for (const [method, path, { maxAttempts }] of [
      ['PUT', '/vault/manifest', config.rateLimit.saves],
      ['POST', '/auth/password', config.rateLimit.auth]
    ] as const) {
      let status = 0
      for (let i = 0; i <= maxAttempts; i++) {
        status = (await request(method, path, alice.token, {})).status
      }
      expect(status).toBe(429)
    }

    expect((await put(owner.body.token, 'repaired')).status).toBe(201)
    const kdfSalt = newKdfSalt()
    const next = await deriveKeys('new password', kdfSalt)
    const changed = await request('POST', '/auth/password', owner.body.token, {
      auth_key: alice.loginKey,
      new_auth_key: next.loginKey,
      new_kdf_salt: kdfSalt,
      wrapped_mk: wrapMasterKey(alice.masterKey, next.uek)
    })
    expect(changed.status).toBe(200)
    expect((await request('GET', '/vault', alice.token)).status).toBe(401)
  })

  it('limits how fast versions can be saved', async () => {
    const { maxAttempts } = config.rateLimit.saves
    config.rateLimit.saves.maxAttempts = 3
    try {
      const statuses = []
      for (let i = 0; i < 4; i++) {
        statuses.push((await put(alice.token, `${i}`)).status)
      }
      expect(statuses).toEqual([201, 200, 200, 429])
    } finally {
      config.rateLimit.saves.maxAttempts = maxAttempts
    }
  })
})

describe('GET /vault/lineage/:version', () => {
  const etagOf = async (version: number) =>
    (await request('GET', `/vault/lineage/${version}`, alice.token)).body.etag

  it('knows every version, also when its content is gone', async () => {
    const etags: string[] = []
    for (let i = 0; i < 15; i++) {
      etags.push((await put(alice.token, `${i}`)).body.etag)
    }
    sqlite.run('DELETE FROM manifest_history')
    for (let i = 0; i < 15; i++) expect(await etagOf(i + 1)).toBe(etags[i])
  })

  it('has no record of what was never there', async () => {
    expect(await etagOf(1)).toBeNull()
    await put(alice.token, 'one')
    expect(await etagOf(2)).toBeNull()
  })

  it('tells another ETag after a backup was restored and saved to', async () => {
    await put(alice.token, 'one')
    const tables = ['manifests', 'manifest_history', 'manifest_lineage']
    for (const table of tables) {
      sqlite.run(`CREATE TEMP TABLE backup_${table} AS SELECT * FROM ${table}`)
    }
    const lost = (await put(alice.token, 'two')).body
    for (const table of tables) {
      sqlite.run(`DELETE FROM ${table}`)
      sqlite.run(`INSERT INTO ${table} SELECT * FROM backup_${table}`)
      sqlite.run(`DROP TABLE backup_${table}`)
    }

    for (const content of ['other', 'another']) {
      expect((await put(alice.token, content)).status).toBe(200)
    }
    expect(await etagOf(lost.version)).toEqual(expect.any(String))
    expect(await etagOf(lost.version)).not.toBe(lost.etag)
  })
})
