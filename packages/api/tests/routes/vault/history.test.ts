// Vault history: GET /vault/history, GET /vault/history/:version,
// GET /vault/lineage/:version, and what a stolen session can do to them
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime
} from 'bun:test'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { config } from '../../../src/config'
import { MAX_VERSIONS } from '../../../src/libs/history-retention'
import { upsertManifest } from '../../../src/services/vault.service'
import { signIn, signUp, signUpWithVaultKey } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { catchErrors } from '../../helpers/console'
import {
  deriveKeys,
  newKdfSalt,
  unwrapMasterKey,
  wrapMasterKey
} from '../../helpers/login-key-client'
import { manifestBody, saveManifest } from '../../helpers/manifest'

const api = createTestApi()
const { sqlite } = api

const HOUR = 3_600_000
const DAY = 24 * HOUR

const text = (base64: string) => Buffer.from(base64, 'base64').toString()

let alice: Awaited<ReturnType<typeof signUpWithVaultKey>>

/** Save over HTTP as a device does: on top of whatever is current */
async function put(token: string, content: string, body?: object) {
  const current = await api.request('GET', '/vault/manifest', { token })
  const version = current.status === 404 ? 1 : current.body.version + 1
  return saveManifest(
    api,
    token,
    { ...manifestBody(version, content), ...body, version },
    current.body.etag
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
      manifestBody(++version, content),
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
  api.reset()
  alice = await signUpWithVaultKey(api)
})
afterEach(() => {
  sqlite.run('DROP TRIGGER IF EXISTS fail')
})

describe('vault history', () => {
  it('lists replaced versions, newest first, and returns their content', async () => {
    expect(
      (await api.request('GET', '/vault/history', { token: alice.token })).body
    ).toEqual({
      versions: []
    })
    const saved = []
    for (const content of ['one', 'two', 'three']) {
      saved.push((await put(alice.token, content)).body)
    }

    const list = await api.request('GET', '/vault/history', {
      token: alice.token
    })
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

    const old = await api.request('GET', '/vault/history/1', {
      token: alice.token
    })
    expect(old.status).toBe(200)
    expect(old.body).toMatchObject({ version: 1, etag: saved[0].etag })
    expect(text(old.body.ciphertext)).toBe('one')
    expect(Buffer.from(old.body.nonce, 'base64')).toHaveLength(24)
  })

  it('shows another account nothing', async () => {
    await put(alice.token, 'one')
    await put(alice.token, 'two')
    const { token } = await signUp(api, 'bob')
    const get = async (path: string) => {
      const { status, body } = await api.request('GET', path, { token })
      return [status, body]
    }
    expect(await get('/vault/history')).toEqual([200, { versions: [] }])
    expect(await get('/vault/history/1')).toEqual([
      404,
      { error: 'Version not found' }
    ])
    expect(await get('/vault/lineage/1')).toEqual([
      200,
      { version: 1, etag: null }
    ])
  })

  it('answers 404 to a version it does not have, or that is not a number', async () => {
    await put(alice.token, 'one')
    for (const version of ['1', '99', '0', 'x', '-1', '1.5', '9'.repeat(30)]) {
      const { status } = await api.request('GET', `/vault/history/${version}`, {
        token: alice.token
      })
      expect([version, status]).toEqual([version, 404])
    }
  })

  it('saves nothing if the history cannot be written', async () => {
    const errors = catchErrors()
    await put(alice.token, 'one')
    for (const table of ['manifest_history', 'manifest_lineage']) {
      sqlite.run(
        `CREATE TRIGGER fail BEFORE INSERT ON ${table}
         BEGIN SELECT RAISE(ABORT, 'disk error'); END`
      )
      expect((await put(alice.token, 'two')).status).toBe(500)
      sqlite.run('DROP TRIGGER fail')
      expect(errors.splice(0)).toEqual([
        'Upsert manifest failed: disk error',
        'Put manifest error: Failed to save manifest'
      ])
    }
    const current = await api.request('GET', '/vault/manifest', {
      token: alice.token
    })
    expect(text(current.body.ciphertext)).toBe('one')
    expect(contents()).toEqual([])
    expect((await put(alice.token, 'two')).status).toBe(200)
  })

  it('adds nothing for a save that is refused', async () => {
    await put(alice.token, 'one')
    const refused = await saveManifest(
      api,
      alice.token,
      manifestBody(2),
      'other'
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
    const changed = await api.request('POST', '/auth/password', {
      token: alice.token,
      body: {
        auth_key: alice.loginKey,
        new_auth_key: next.loginKey,
        new_kdf_salt: newSalt,
        wrapped_mk: wrapMasterKey(alice.masterKey, next.uek)
      }
    })
    expect(changed.status).toBe(200)

    const key = unwrapMasterKey(changed.body.wrapped_mk, next.uek)
    const old = await api.request('GET', '/vault/history/1', {
      token: changed.body.token
    })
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
    const first = manifestBody(1, 'one')
    await put(alice.token, '', first)
    await put(alice.token, 'two')
    for (let i = 0; i < 20; i++) await put(alice.token, `junk ${i}`)
    // Its content is no longer kept, but it is still known
    sqlite.run('DELETE FROM manifest_history WHERE version = 1')

    expect((await put(alice.token, '', first)).status).toBe(400)
    const { body: current } = await api.request('GET', '/vault/manifest', {
      token: alice.token
    })
    const { nonce, ciphertext } = current
    expect((await put(alice.token, '', { nonce, ciphertext })).status).toBe(400)
    expect(
      (await api.request('GET', '/vault/manifest', { token: alice.token })).body
    ).toEqual(current)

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
        const { status } = await api.request(method, path, {
          token: alice.token,
          body: {}
        })
        expect([method, path, status]).toEqual([method, path, 404])
      }
    }
    expect(contents()).toEqual(['one'])
  })

  it('cannot use up the limits that its owner needs to get rid of it', async () => {
    const owner = await signIn(api, alice)
    for (const [method, path, { maxAttempts }] of [
      ['PUT', '/vault/manifest', config.rateLimit.saves],
      ['POST', '/auth/password', config.rateLimit.auth]
    ] as const) {
      let status = 0
      for (let i = 0; i <= maxAttempts; i++) {
        status = (
          await api.request(method, path, { token: alice.token, body: {} })
        ).status
      }
      expect(status).toBe(429)
    }

    expect((await put(owner, 'repaired')).status).toBe(201)
    const kdfSalt = newKdfSalt()
    const next = await deriveKeys('new password', kdfSalt)
    const changed = await api.request('POST', '/auth/password', {
      token: owner,
      body: {
        auth_key: alice.loginKey,
        new_auth_key: next.loginKey,
        new_kdf_salt: kdfSalt,
        wrapped_mk: wrapMasterKey(alice.masterKey, next.uek)
      }
    })
    expect(changed.status).toBe(200)
    expect(
      (await api.request('GET', '/vault', { token: alice.token })).status
    ).toBe(401)
  })

  it('limits how fast versions can be saved', async () => {
    const { maxAttempts } = config.rateLimit.saves
    for (let i = 1; i <= maxAttempts; i++) {
      const { status } = await put(alice.token, `${i}`)
      expect(status).toBe(i === 1 ? 201 : 200)
    }
    const res = await put(alice.token, 'one too many')
    expect(res.status).toBe(429)
    expect(res.headers.get('X-RateLimit-Limit')).toBe(String(maxAttempts))
  })
})

describe('GET /vault/lineage/:version', () => {
  const etagOf = async (version: number) =>
    (
      await api.request('GET', `/vault/lineage/${version}`, {
        token: alice.token
      })
    ).body.etag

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
