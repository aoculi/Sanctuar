import { vi } from 'vitest'

import {
  ERROR_MESSAGES,
  SESSION_ERROR_CODES
} from '../../../api/src/libs/errors'

type Account = {
  userId: string
  kdfSalt: string
  hkdfSalt: string | null
  wrappedMk: string | null
  password?: string
  authKey?: string
  keyId?: string
  oldKeys?: string
}

type Session = {
  id: string
  userId: string
  token: string
  browser: string | null
  os: string | null
  created_at: number
  last_used_at: number | null
  /** The access token is no longer valid, the session still is */
  tokenExpired?: boolean
}

type Manifest = {
  version: number
  nonce: string
  ciphertext: string
  /** 'etag' if not set */
  etag?: string
}
type OldManifest = Manifest & { userId?: string }

type Reply = {
  status: number
  body?: unknown
  headers?: Record<string, string>
}
type Body = Record<string, string>

/** What a session ended with, by the code of the answer */
const ENDINGS: Record<string, string> = {
  session_revoked: ERROR_MESSAGES.SESSION_REVOKED,
  session_expired: ERROR_MESSAGES.SESSION_EXPIRED,
  session_too_old: ERROR_MESSAGES.SESSION_TOO_OLD,
  account_deleted: ERROR_MESSAGES.ACCOUNT_DELETED
}

const error = (status: number, message: string, code?: string): Reply => ({
  status,
  body: { error: message, code }
})

const VERSION_CONFLICT = 'Version conflict: version must be current + 1'

/** An older server, without what was asked for. The text is not JSON there */
const NO_ROUTE: Reply = { status: 404 }

const randomSalt = (length: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))))

/**
 * The API as seen by the extension, behind a stubbed `fetch`, which records every
 * request. For what is hard to cause with the real one: a server that is older, that
 * lost something, or that answers in the middle of something else.
 *
 * tests/journeys/fake-server.test.ts asks it and the real API the same questions,
 * and fails if the answers differ. It does not check the input, nor limit anything
 * but signing up and in. What needs no trick belongs in tests/journeys.
 */
export class FakeAuthServer {
  accounts = new Map<string, Account>()
  manifests = new Map<string, Manifest>()
  /** What `manifests` had before, oldest first. null is a server without history */
  history: OldManifest[] | null = []
  sessions: Session[] = []
  /** Tokens of ended sessions, with the code they are refused with */
  ended = new Map<string, string>()
  private tokens = 0
  /** Sign-ups and logins together until a 429, as the server counts them */
  triesLeft = Infinity
  /** False is a server from before signing up also opened a session */
  registerLogsIn = true
  /** False is a server from before the vault key could change */
  canRekey = true
  /** Real ids are random: give a second server another one for the same login */
  idOf = (login: string) => `u_${login}`
  pins = new Map<
    string,
    { userId: string; proof: string; share: string; failed: number }
  >()
  requests: { path: string; body: string }[] = []
  /**
   * Answer a path differently: return undefined to go on as usual.
   * 'offline' never reaches the server, 'lost' does but without an answer.
   */
  override: (
    path: string,
    body: Body
  ) => Reply | 'offline' | 'lost' | undefined = () => undefined

  install() {
    vi.stubGlobal('fetch', this.fetch)
    return this
  }

  /** An account as older versions made them */
  addPasswordAccount(login: string, account: Partial<Account> = {}): Account {
    const created: Account = {
      userId: `u_${login}`,
      kdfSalt: randomSalt(32),
      hkdfSalt: randomSalt(16),
      wrappedMk: null,
      ...account
    }
    this.accounts.set(login, created)
    return created
  }

  /** Turn an account into one from before login keys, with the same vault */
  makeOlder = (login: string, password: string) => {
    const account = this.accounts.get(login)!
    account.password = password
    delete account.authKey
  }

  /** Sign in to an account on another device */
  addSession(userId: string, session: Partial<Session> = {}): Session {
    const number = ++this.tokens
    const created: Session = {
      id: `s${number}`,
      userId,
      token: `${userId}.${number}`,
      browser: 'Firefox',
      os: 'Linux',
      created_at: Date.now(),
      last_used_at: Date.now(),
      ...session
    }
    this.sessions.push(created)
    return created
  }

  endSessions(which: (session: Session) => boolean, code = 'session_revoked') {
    const ending = this.sessions.filter(which)
    for (const { token } of ending) this.ended.set(token, code)
    this.sessions = this.sessions.filter((session) => !which(session))
    return ending.length
  }

  paths = () => this.requests.map((request) => request.path)
  received = (text: string) =>
    this.requests.some((request) => request.body.includes(text))

  fetch = async (input: string, init: RequestInit = {}) => {
    const path = new URL(input).pathname.replace(/^\/api\/*/, '/')
    const text = (init.body as string | undefined) ?? ''
    const body = (text ? JSON.parse(text) : {}) as Body
    this.requests.push({ path, body: text })

    const headers = init.headers as Body
    const token = headers.Authorization?.replace('Bearer ', '')
    const override = this.override(path, body)
    const reply =
      override && override !== 'lost'
        ? override
        : this.answer(
            `${init.method ?? 'GET'} ${path}`,
            body,
            token,
            headers['If-Match']
          )
    if (reply === 'offline' || override === 'lost')
      throw new TypeError('Failed to fetch')
    return new Response(
      typeof reply.body === 'object' ? JSON.stringify(reply.body) : null,
      { status: reply.status, headers: reply.headers }
    )
  }

  private loginAnswer(account: Account) {
    return {
      user_id: account.userId,
      auth_scheme: account.password ? 1 : 2,
      token: this.addSession(account.userId).token,
      expires_at: Date.now() + 3_600_000,
      created_at: Date.now(),
      kdf: {
        algo: 'argon2id',
        salt: account.kdfSalt,
        m: 524288,
        t: 3,
        p: 1,
        hkdf_salt: account.hkdfSalt
      },
      wrapped_mk: account.wrappedMk,
      key_id: account.keyId ?? null
    }
  }

  private answerPin(
    userId: string,
    method: string,
    id: string,
    body: Body
  ): Reply {
    const ok: Reply = { status: 200, body: { ok: true } }
    const pin = this.pins.get(id)
    const isOwn = pin?.userId === userId
    if (method === 'DELETE') {
      if (isOwn) this.pins.delete(id)
      return ok
    }
    if (method === 'PUT') {
      const { proof, share } = body
      this.pins.set(id, { userId, proof, share, failed: 0 })
      return ok
    }
    if (!pin || !isOwn) return error(404, 'PIN not set')
    if (body.proof === pin.proof) {
      pin.failed = 0
      return { status: 200, body: { share: pin.share } }
    }
    if (++pin.failed >= 3) this.pins.delete(id)
    return {
      status: 403,
      body: {
        error: 'Invalid PIN',
        details: { attempts_left: 3 - pin.failed }
      }
    }
  }

  /** Save over the vault, as a client with a session could */
  overwrite(
    userId: string,
    next: Omit<Manifest, 'version' | 'etag'>
  ): Manifest {
    const current = this.manifests.get(userId)
    if (current) this.history?.push({ etag: 'etag', ...current, userId })
    const version = (current?.version ?? 0) + 1
    const saved = {
      ...next,
      version,
      etag: version === 1 ? 'etag' : `etag-${version}-${next.nonce}`
    }
    this.manifests.set(userId, saved)
    return saved
  }

  private showManifest(userId: string, manifest: Manifest) {
    const { version, etag = 'etag', nonce, ciphertext } = manifest
    return {
      vault_id: userId,
      version,
      etag,
      nonce,
      ciphertext,
      size: atob(ciphertext).length,
      updated_at: Date.now()
    }
  }

  private answerHistory(path: string, userId: string): Reply {
    if (!this.history) return NO_ROUTE
    const history = this.history.filter(
      (entry) => (entry.userId ?? userId) === userId
    )
    const [, , route, number] = path.split('/')
    if (!number) {
      const versions = history.toReversed().map((entry) => ({
        version: entry.version,
        etag: entry.etag ?? 'etag',
        size: atob(entry.ciphertext).length,
        created_at: Date.now() - 60_000,
        replaced_at: Date.now()
      }))
      return { status: 200, body: { versions } }
    }
    const version = Number(number)
    const isIt = (entry: Manifest) => entry.version === version
    const found = history.find(isIt)
    if (route === 'lineage') {
      const current = this.manifests.get(userId)
      const known = current && isIt(current) ? current : found
      return {
        status: 200,
        body: { version, etag: known ? (known.etag ?? 'etag') : null }
      }
    }
    return found
      ? { status: 200, body: this.showManifest(userId, found) }
      : error(404, 'Version not found')
  }

  private answer(
    route: string,
    body: Body,
    token?: string,
    ifMatch?: string
  ): Reply {
    const byLogin = this.accounts.get(body.login)
    const session = this.sessions.find((s) => s.token === token)
    const user = [...this.accounts.values()].find(
      (a) => a.userId === session?.userId
    )

    if (
      (route === 'POST /auth/register' || route === 'POST /auth/login') &&
      --this.triesLeft < 0
    ) {
      return {
        ...error(429, 'Too many requests. Please try again later.'),
        headers: { 'Retry-After': '40' }
      }
    }

    switch (route) {
      case 'GET /':
        return { status: 200, body: { status: 'ok', message: 'Sanctuar API' } }

      case 'POST /auth/prelogin':
        return {
          status: 200,
          body: byLogin?.password
            ? { auth_scheme: 1, salt: null }
            : { auth_scheme: 2, salt: byLogin?.kdfSalt ?? btoa('f'.repeat(32)) }
        }

      case 'POST /auth/register': {
        if (byLogin) return error(409, ERROR_MESSAGES.LOGIN_EXISTS)
        const account = {
          userId: this.idOf(body.login),
          kdfSalt: body.kdf_salt,
          hkdfSalt: body.hkdf_salt,
          authKey: body.auth_key,
          wrappedMk: null
        }
        this.accounts.set(body.login, account)
        return {
          status: 201,
          body: this.registerLogsIn
            ? this.loginAnswer(account)
            : {
                user_id: account.userId,
                auth_scheme: 2,
                kdf: this.loginAnswer(account).kdf
              }
        }
      }

      case 'POST /auth/login':
        if (!byLogin) return error(401, ERROR_MESSAGES.INVALID_CREDENTIALS)
        if (body.password !== undefined && !byLogin.password) {
          return error(409, ERROR_MESSAGES.LOGIN_KEY_REQUIRED)
        }
        if (
          body.password !== undefined
            ? body.password !== byLogin.password
            : !byLogin.authKey || body.auth_key !== byLogin.authKey
        ) {
          return error(401, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        return { status: 200, body: this.loginAnswer(byLogin) }
    }

    if (!user || !session) {
      if (!token) return error(401, ERROR_MESSAGES.MISSING_AUTH_HEADER)
      let code = this.ended.get(token) ?? SESSION_ERROR_CODES.TOKEN_INVALID
      // The access token ended long before: only these look at the session too
      if (
        code === SESSION_ERROR_CODES.SESSION_EXPIRED &&
        !['POST /auth/refresh', 'POST /auth/logout'].includes(route)
      ) {
        code = SESSION_ERROR_CODES.TOKEN_INVALID
      }
      return error(401, ENDINGS[code] ?? ERROR_MESSAGES.INVALID_TOKEN, code)
    }
    if (route === 'POST /auth/logout') {
      this.endSessions((s) => s === session)
      return { status: 200, body: { ok: true } }
    }
    if (route === 'POST /auth/refresh') {
      session.token = `${user.userId}.${++this.tokens}`
      session.tokenExpired = false
      return {
        status: 200,
        body: {
          token: session.token,
          expires_at: Date.now() + 3_600_000,
          created_at: Date.now()
        }
      }
    }
    if (session.tokenExpired) {
      return error(
        401,
        ERROR_MESSAGES.INVALID_TOKEN,
        SESSION_ERROR_CODES.TOKEN_INVALID
      )
    }
    const isOther = (s: Session) =>
      s.userId === user.userId && s.id !== session.id
    if (route.startsWith('DELETE /auth/sessions')) {
      return error(403, ERROR_MESSAGES.UPDATE_TO_SIGN_OUT)
    }
    const pinRoute =
      /^(PUT|POST|DELETE) \/pin\/([\w-]{16,64})(\/unlock)?$/.exec(route)
    if (pinRoute) {
      return this.answerPin(user.userId, pinRoute[1], pinRoute[2], body)
    }

    const manifest = this.manifests.get(user.userId)
    if (/^GET \/vault\/(history|lineage)/.test(route)) {
      return this.answerHistory(route.slice(4), user.userId)
    }
    switch (route) {
      case 'POST /auth/upgrade':
        if (user.authKey) {
          return user.authKey === body.auth_key
            ? { status: 200, body: { ok: true } }
            : error(409, ERROR_MESSAGES.ALREADY_UPGRADED)
        }
        if (!user.wrappedMk) {
          return error(409, ERROR_MESSAGES.VAULT_NOT_INITIALIZED)
        }
        if (body.password !== user.password) {
          return error(403, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        user.authKey = body.auth_key
        delete user.password
        return { status: 200, body: { ok: true } }

      case 'POST /user/wmk':
        if (user.wrappedMk && user.wrappedMk !== body.wrapped_mk) {
          return error(409, ERROR_MESSAGES.WMK_EXISTS)
        }
        user.wrappedMk = body.wrapped_mk
        return { status: 200, body: { ok: true } }

      case 'POST /auth/password':
        if (!user.authKey) return error(409, ERROR_MESSAGES.UPGRADE_REQUIRED)
        if (body.auth_key !== user.authKey) {
          return error(403, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        user.authKey = body.new_auth_key
        user.kdfSalt = body.new_kdf_salt
        user.wrappedMk = body.wrapped_mk
        this.endSessions((s) => s.userId === user.userId)
        return { status: 200, body: this.loginAnswer(user) }

      case 'GET /vault/keys':
        if (!this.canRekey) break
        return {
          status: 200,
          body: { key_id: user.keyId ?? null, old_keys: user.oldKeys ?? null }
        }

      case 'POST /auth/rekey': {
        if (!this.canRekey) break
        if (!user.authKey) return error(409, ERROR_MESSAGES.UPGRADE_REQUIRED)
        if (body.auth_key !== user.authKey) {
          return error(403, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        if (body.previous_key_id !== (user.keyId ?? null)) {
          return error(409, ERROR_MESSAGES.CREDENTIALS_CHANGED)
        }
        const next = body.manifest as unknown as Manifest
        if (!manifest || body.etag !== (manifest.etag ?? 'etag')) {
          return error(409, ERROR_MESSAGES.VAULT_CHANGED, 'vault_changed')
        }
        if (next.version !== manifest.version + 1) {
          return error(409, VERSION_CONFLICT)
        }
        Object.assign(user, {
          authKey: body.new_auth_key,
          kdfSalt: body.new_kdf_salt,
          wrappedMk: body.wrapped_mk,
          keyId: body.key_id,
          oldKeys: body.old_keys
        })
        const { etag } = this.overwrite(user.userId, {
          nonce: next.nonce,
          ciphertext: next.ciphertext
        })
        for (const [id, { userId }] of this.pins) {
          if (userId === user.userId) this.pins.delete(id)
        }
        this.endSessions((s) => s.userId === user.userId)
        return {
          status: 200,
          body: { ...this.loginAnswer(user), manifest_etag: etag }
        }
      }

      case 'POST /auth/delete':
        if (!user.authKey) return error(409, ERROR_MESSAGES.UPGRADE_REQUIRED)
        if (body.auth_key !== user.authKey) {
          return error(403, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        this.endSessions((s) => s.userId === user.userId, 'account_deleted')
        // Also for devices that were signed out before
        for (const ended of this.ended.keys()) {
          if (ended.startsWith(`${user.userId}.`)) {
            this.ended.set(ended, 'account_deleted')
          }
        }
        this.manifests.delete(user.userId)
        this.history &&= this.history.filter((v) => v.userId !== user.userId)
        for (const [id, { userId }] of this.pins) {
          if (userId === user.userId) this.pins.delete(id)
        }
        for (const [login, account] of this.accounts) {
          if (account === user) this.accounts.delete(login)
        }
        return { status: 200, body: { ok: true } }

      case 'GET /auth/session':
        return {
          status: 200,
          body: {
            user_id: user.userId,
            valid: true,
            expires_at: Date.now() + 30 * 86_400_000
          }
        }

      case 'GET /auth/sessions':
        return {
          status: 200,
          body: {
            sessions: this.sessions
              .filter((s) => s.userId === user.userId)
              .sort(
                (a, b) =>
                  (b.last_used_at ?? b.created_at) -
                  (a.last_used_at ?? a.created_at)
              )
              .map(({ id, browser, os, created_at, last_used_at }) => ({
                id,
                current: id === session.id,
                browser,
                os,
                created_at,
                last_used_at
              }))
          }
        }

      case 'POST /auth/sessions/end':
        if (!user.authKey) return error(409, ERROR_MESSAGES.UPGRADE_REQUIRED)
        if (body.auth_key !== user.authKey) {
          return error(403, ERROR_MESSAGES.INVALID_CREDENTIALS)
        }
        if (body.session_id === session.id) {
          return error(409, ERROR_MESSAGES.USE_LOGOUT)
        }
        return {
          status: 200,
          body: {
            ended: this.endSessions(
              (s) =>
                isOther(s) && (!body.session_id || s.id === body.session_id)
            )
          }
        }

      case 'GET /vault':
        return {
          status: 200,
          body: {
            vault_id: user.userId,
            version: manifest?.version ?? 0,
            bytes_total: manifest ? atob(manifest.ciphertext).length : 0,
            has_manifest: !!manifest,
            updated_at: Date.now()
          }
        }

      case 'GET /vault/manifest':
        return manifest
          ? { status: 200, body: this.showManifest(user.userId, manifest) }
          : error(404, 'Manifest not found')

      case 'PUT /vault/manifest':
        if (user.keyId && body.key_id !== user.keyId) {
          return error(403, ERROR_MESSAGES.VAULT_KEY_CHANGED)
        }
        if (manifest && !ifMatch) {
          return error(409, 'If-Match header required for updates')
        }
        if (manifest && ifMatch !== (manifest.etag ?? 'etag')) {
          return error(409, 'ETag mismatch')
        }
        if (Number(body.version) !== (manifest?.version ?? 0) + 1) {
          return error(409, VERSION_CONFLICT)
        }
        if (
          [manifest, ...(this.history ?? [])].some(
            (saved) => saved?.nonce === body.nonce
          )
        ) {
          return error(400, 'This manifest was already saved before')
        }
        const { version, etag } = this.overwrite(user.userId, {
          nonce: body.nonce,
          ciphertext: body.ciphertext
        })
        return {
          status: manifest ? 200 : 201,
          body: {
            vault_id: user.userId,
            version,
            etag,
            updated_at: Date.now()
          }
        }
    }
    return NO_ROUTE
  }
}
