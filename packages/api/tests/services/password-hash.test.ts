// Server-side password hash: its cost, and the upgrade to it at login
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as argon2 from '@node-rs/argon2'
import { config } from '../../src/config'
import { needsRehash, verifyPassword } from '../../src/libs/crypto'
import { withHashingMemory } from '../../src/libs/hash-limiter'
import { addPasswordAccount } from '../helpers/accounts'
import { createTestApi } from '../helpers/api'
import { testUsers } from '../helpers/fixtures'

const api = createTestApi()
const { alice } = testUsers
const wrongPassword = { ...alice, password: 'WrongPass1!' }
const concurrency = { ...config.argon2.concurrency }

const logIn = (body: unknown) => api.request('POST', '/auth/login', { body })
const storedHash = () =>
  api.sqlite
    .query<{ auth_hash: string }, []>('SELECT auth_hash FROM users')
    .get()!.auth_hash

/**
 * Store the kind of hash that accounts have from before. Those need 512 MB, twice
 * the budget, so this is a small one that also needs twice a smaller budget
 */
async function useOlderHash() {
  const older = await argon2.hash(alice.password, {
    algorithm: argon2.Algorithm.Argon2id,
    memoryCost: 8192,
    timeCost: 3,
    parallelism: 1,
    outputLen: 32
  })
  config.argon2.concurrency.memoryBudget = 4096
  api.sqlite.run('UPDATE users SET auth_hash = ?', [older])
  return older
}

beforeEach(async () => {
  api.reset()
  await addPasswordAccount(api, alice)
})
afterEach(() => {
  Object.assign(config.argon2.concurrency, concurrency)
})

describe('a password hash with older parameters', () => {
  it('still works, and is replaced at login', async () => {
    const older = await useOlderHash()
    expect(needsRehash(older)).toBe(true)

    expect((await logIn(alice)).status).toBe(200)
    const upgraded = storedHash()
    expect(upgraded).not.toBe(older)
    expect(needsRehash(upgraded)).toBe(false)
    expect(await verifyPassword(upgraded, alice.password)).toBe(true)

    // Nothing left to upgrade
    expect((await logIn(alice)).status).toBe(200)
    expect(storedHash()).toBe(upgraded)
  })

  it('stays when the password is wrong', async () => {
    const older = await useOlderHash()
    expect((await logIn(wrongPassword)).status).toBe(401)
    expect(storedHash()).toBe(older)
  })
})

describe('a login with a password', () => {
  it('gets a 503 when too many others are being checked', async () => {
    config.argon2.concurrency.maxQueued = 1
    // Takes all the memory until it is told to end
    let finish = () => {}
    const running = withHashingMemory(
      concurrency.memoryBudget,
      () => new Promise<void>((resolve) => (finish = resolve))
    )

    const logins = [logIn(alice), logIn(alice)]
    // One of them waits for the memory, so this is the other one
    const refused = await Promise.race(logins)
    expect(refused.status).toBe(503)
    expect(refused.headers.get('Retry-After')).toBe('5')

    finish()
    await running
    const statuses = (await Promise.all(logins)).map(({ status }) => status)
    expect([...statuses].sort()).toEqual([200, 503])
  })

  // Otherwise the time it takes would tell which accounts exist
  it('does the same work for an unknown account as for a wrong password', async () => {
    const verify = spyOn(argon2, 'verify')
    const workFor = async (login: string) => {
      verify.mockClear()
      const res = await logIn({ ...wrongPassword, login })
      expect(res.status).toBe(401)
      // Algorithm, version and cost
      return verify.mock.calls.map(([hash]) =>
        String(hash).split('$').slice(1, 4)
      )
    }
    const { memoryCost: m, timeCost: t, parallelism: p } = config.argon2.auth
    const expected = [['argon2id', 'v=19', `m=${m},t=${t},p=${p}`]]
    expect(await workFor(alice.login)).toEqual(expected)
    expect(await workFor('nobody')).toEqual(expected)
  })
})
