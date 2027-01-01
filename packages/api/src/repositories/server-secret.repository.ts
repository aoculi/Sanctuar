// Server secret repository - random values created once and kept in the database
import { eq } from 'drizzle-orm'
import { db } from '../database/db'
import { serverSecrets } from '../database/schema'
import { generateSaltBuffer } from '../libs/crypto'

/**
 * Get a 32-byte server secret, creating it on first use
 * @param name - Name of the secret
 */
export async function getOrCreateServerSecret(name: string): Promise<Buffer> {
  const find = () =>
    db.select().from(serverSecrets).where(eq(serverSecrets.name, name)).get()

  const existing = find()
  if (existing) return existing.value

  // Another process may create it at the same moment: the first one wins
  db.insert(serverSecrets)
    .values({ name, value: generateSaltBuffer(32), createdAt: Date.now() })
    .onConflictDoNothing()
    .run()
  return find()!.value
}
