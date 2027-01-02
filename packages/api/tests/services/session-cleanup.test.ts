// The maximum length of a session, and the deletion of old ones
import { beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { config } from '../../src/config'
import { parseExpirationToMs } from '../../src/libs/jwt'
import * as sessionRepository from '../../src/repositories/session.repository'
import { cleanUpSessions } from '../../src/services/session-cleanup.service'
import { signIn, signUp } from '../helpers/accounts'
import { createTestApi } from '../helpers/api'
import { catchErrors } from '../helpers/console'
import { getJwtId } from '../helpers/sessions'

const api = createTestApi()
const { sqlite } = api

const DAY = 24 * 60 * 60 * 1000
const MAX_AGE = parseExpirationToMs(config.jwt.sessionMaxAge)
const KEPT_FOR = parseExpirationToMs(config.jwt.sessionKeptFor)

let account: Awaited<ReturnType<typeof signUp>>
const logIn = () => signIn(api, account)
const change = (token: string, column: string, value: number) =>
  sqlite.run(`UPDATE sessions SET ${column} = ? WHERE jwt_id = ?`, [
    value,
    getJwtId(token)
  ])
const refresh = (token: string) =>
  api.request('POST', '/auth/refresh', { token })
const countSessions = () =>
  sqlite.query<{ n: number }, []>('SELECT count(*) n FROM sessions').get()!.n

beforeEach(async () => {
  api.reset()
  account = await signUp(api)
  // Each test opens its own
  sqlite.run('DELETE FROM sessions')
})

describe('the maximum length of a session', () => {
  it('refuses a session that started too long ago, however much it is used', async () => {
    const token = await logIn()
    change(token, 'created_at', Date.now() - MAX_AGE + DAY)
    expect((await refresh(token)).status).toBe(200)

    change(token, 'created_at', Date.now() - MAX_AGE - 1000)
    for (const [method, path] of [
      ['POST', '/auth/refresh'],
      ['GET', '/auth/session'],
      ['GET', '/auth/sessions']
    ]) {
      const res = await api.request(method, path, { token })
      expect(res.status).toBe(401)
      expect(res.body.code).toBe('session_too_old')
    }
  })

  it('still tells a device that was signed out, or not used for a month', async () => {
    const token = await logIn()
    change(token, 'created_at', Date.now() - MAX_AGE - 1000)
    change(token, 'expires_at', Date.now() - 1000)
    expect((await refresh(token)).body.code).toBe('session_expired')
    change(token, 'revoked_at', Date.now())
    expect((await refresh(token)).body.code).toBe('session_revoked')
  })

  it('leaves such a session out of the list', async () => {
    const old = await logIn()
    change(old, 'created_at', Date.now() - MAX_AGE - 1000)
    const res = await api.request('GET', '/auth/sessions', {
      token: await logIn()
    })
    expect(res.body.sessions).toHaveLength(1)
  })
})

describe('cleanUpSessions', () => {
  it('deletes only sessions that were over long ago', async () => {
    const [current, expired, old] = [
      await logIn(),
      await logIn(),
      await logIn()
    ]
    change(expired, 'expires_at', Date.now() - KEPT_FOR + DAY)
    change(old, 'expires_at', Date.now() - KEPT_FOR - 1000)
    await cleanUpSessions()

    expect(countSessions()).toBe(2)
    expect(
      (await api.request('GET', '/auth/session', { token: current })).status
    ).toBe(200)
    // This device still has to erase its copy, and is told so
    expect((await refresh(expired)).body.code).toBe('session_expired')
  })

  it('only logs the error when it fails', async () => {
    await logIn()
    const errors = catchErrors()
    const deletion = spyOn(sessionRepository, 'deleteExpiredSessions')
    deletion.mockRejectedValue(new Error('database is locked'))
    await cleanUpSessions()
    expect(deletion).toHaveBeenCalledTimes(1)
    expect(errors).toEqual(['Session clean-up failed: database is locked'])
    expect(countSessions()).toBe(1)
  })
})
