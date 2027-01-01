// Migrations, on a database with rows from before them
import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

const files = readdirSync('./drizzle')
  .filter((file) => file.endsWith('.sql'))
  .sort()
const apply = (sqlite: Database, file: string) => {
  for (const statement of readFileSync(`./drizzle/${file}`, 'utf8').split(
    '--> statement-breakpoint'
  )) {
    sqlite.run(statement)
  }
}

describe('0005_login_key migration', () => {
  it('keeps existing accounts and stores the HKDF salt they already use', () => {
    const sqlite = new Database(':memory:')
    files.filter((f) => f < '0005').forEach((f) => apply(sqlite, f))

    const insert = (id: string, hkdfSalt: Buffer | null) =>
      sqlite.run(
        `INSERT INTO users (user_id, login, auth_hash, kdf_salt, hkdf_salt, wmk_nonce, wmk_ciphertext, created_at, updated_at)
         VALUES (?, ?, 'hash', ?, ?, ?, ?, 1, 1)`,
        [
          id,
          id,
          Buffer.alloc(32, 1),
          hkdfSalt,
          Buffer.alloc(24),
          Buffer.alloc(48)
        ]
      )
    insert('old', null)
    insert('recent', Buffer.alloc(16, 2))
    const before = sqlite.prepare('SELECT * FROM users ORDER BY login').all()

    apply(sqlite, files.find((f) => f.startsWith('0005'))!)

    const after = sqlite.prepare('SELECT * FROM users ORDER BY login').all()
    expect(after).toEqual([
      {
        ...(before[0] as object),
        hkdf_salt: new Uint8Array(32).fill(1),
        auth_scheme: 1
      },
      { ...(before[1] as object), auth_scheme: 1 }
    ])
  })
})

describe('0006_active_sessions migration', () => {
  it('keeps existing sessions, without claiming to know their device', () => {
    const sqlite = new Database(':memory:')
    files.filter((f) => f < '0006').forEach((f) => apply(sqlite, f))
    sqlite.run(
      `INSERT INTO users (user_id, login, auth_hash, kdf_salt, created_at, updated_at)
       VALUES ('u', 'u', 'hash', x'00', 1, 1)`
    )
    const insert = (id: string, revokedAt: number | null) =>
      sqlite.run(
        `INSERT INTO sessions (session_id, user_id, jwt_id, expires_at, created_at, revoked_at)
         VALUES (?, 'u', ?, 9, 1, ?)`,
        [`s_${id}`, `jti_${id}`, revokedAt]
      )
    insert('active', null)
    insert('ended', 5)
    const select = 'SELECT * FROM sessions ORDER BY session_id'
    const before = sqlite.prepare(select).all() as object[]

    apply(sqlite, files.find((f) => f.startsWith('0006'))!)

    expect(sqlite.prepare(select).all()).toEqual(
      before.map((row) => ({
        ...row,
        browser: null,
        os: null,
        last_used_at: null
      }))
    )
    expect(sqlite.prepare('SELECT * FROM deleted_accounts').all()).toEqual([])
  })
})
