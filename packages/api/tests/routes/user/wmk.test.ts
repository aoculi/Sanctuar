// The wrapped master key: the key of the vault, encrypted with the password
import { beforeEach, describe, expect, it } from 'bun:test'
import { signUp } from '../../helpers/accounts'
import { createTestApi } from '../../helpers/api'
import { catchErrors } from '../../helpers/console'
import { randomWrappedMk } from '../../helpers/login-key-client'

const api = createTestApi()

describe('POST /user/wmk', () => {
  let alice: Awaited<ReturnType<typeof signUp>>
  beforeEach(async () => {
    api.reset()
    alice = await signUp(api)
  })

  const upload = (body: object, { token } = alice) =>
    api.request('POST', '/user/wmk', { token, body })
  /** The key that a device gets when it signs in */
  const keyAtSignIn = async ({ login, loginKey } = alice) => {
    const body = { login, auth_key: loginKey }
    return (await api.request('POST', '/auth/login', { body })).body.wrapped_mk
  }
  const storedLabel = () =>
    api.sqlite
      .query<{ wmk_label: string }, []>('SELECT wmk_label FROM users')
      .get()!.wmk_label

  it.each([
    ['its label', { label: 'custom' }, 'custom'],
    ['the label "wmk_v1" if there is none', {}, 'wmk_v1']
  ])('stores the key with %s', async (_name, label, stored) => {
    const { status, body } = await upload({
      wrapped_mk: randomWrappedMk(),
      ...label
    })
    expect(status).toBe(200)
    expect(body).toEqual({ ok: true })
    expect(storedLabel()).toBe(stored)
  })

  it('never replaces a key, which would make the vault unreadable', async () => {
    const errors = catchErrors()
    const first = randomWrappedMk()
    await upload({ wrapped_mk: first })

    const res = await upload({ wrapped_mk: randomWrappedMk(), label: 'new' })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('Wrapped master key already set')
    expect(errors).toEqual([
      'WMK upload failed: Wrapped master key already set'
    ])
    expect(await keyAtSignIn()).toBe(first)
    expect(storedLabel()).toBe('wmk_v1')
  })

  it('accepts the same key again, as after a lost answer', async () => {
    const wrapped_mk = randomWrappedMk()
    expect((await upload({ wrapped_mk })).status).toBe(200)
    expect((await upload({ wrapped_mk })).status).toBe(200)
  })

  it('stores only one of two first keys sent at once', async () => {
    catchErrors()
    const keys = [randomWrappedMk(), randomWrappedMk()]
    const statuses = (
      await Promise.all(keys.map((wrapped_mk) => upload({ wrapped_mk })))
    ).map(({ status }) => status)
    expect([...statuses].sort()).toEqual([200, 409])
    expect(await keyAtSignIn()).toBe(keys[statuses.indexOf(200)])
  })

  it('keeps a key for each user', async () => {
    const bob = await signUp(api, 'bob')
    const keys = [randomWrappedMk(), randomWrappedMk()]
    await upload({ wrapped_mk: keys[0] })
    await upload({ wrapped_mk: keys[1] }, bob)
    expect(await keyAtSignIn()).toBe(keys[0])
    expect(await keyAtSignIn(bob)).toBe(keys[1])
  })

  // A nonce of 24 bytes and an authentication tag of 16
  it('accepts a key of 40 bytes, and none that is shorter', async () => {
    const key = (bytes: number) => Buffer.alloc(bytes).toString('base64')
    expect((await upload({ wrapped_mk: key(39) })).status).toBe(400)
    expect((await upload({ wrapped_mk: key(40) })).status).toBe(200)
  })

  it.each([
    ['no key', { label: 'wmk_v1' }],
    ['text that is too short for a key', { wrapped_mk: 'not-valid-base64!!!' }],
    ['a key that is too long', { wrapped_mk: 'A'.repeat(1028) }],
    [
      'a key with characters that are not base64',
      { wrapped_mk: `!!!${randomWrappedMk()}` }
    ]
  ])('refuses %s', async (_name, body) => {
    const res = await upload(body)
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Invalid input')
    expect(Object.keys(res.body.details)).toEqual(['wrapped_mk'])
    expect(await keyAtSignIn()).toBeNull()
  })
})
