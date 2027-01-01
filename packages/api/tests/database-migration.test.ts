// The login key migration, on a database with accounts from before it
import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

describe('0005_login_key migration', () => {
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
