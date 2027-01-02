import { vi } from 'vitest'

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

type Reply = {
  status: number
  body?: unknown
  headers?: Record<string, string>
}
type Body = Record<string, string>

const error = (status: number, message: string, code?: string): Reply => ({
  status,
  body: { error: message, code }
})

const randomSalt = (length: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))))

/**
 * The API as seen by the extension, behind a stubbed `fetch`. It follows
 * packages/api/README.md, "Login keys", "PIN unlock" and "Vault history" (which it
 * keeps for one account, without removing anything), and records every request.
 */
export class FakeAuthServer {
  accounts = new Map<string, Account>()
  manifests = new Map<string, Manifest>()
  /** What `manifests` had before, oldest first. null is a server without history */
  history: Manifest[] | null = []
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
  pins = new Map<string, { proof: string; share: string; failed: number }>()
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
      reply.body === undefined ? null : JSON.stringify(reply.body),
      { status: reply.status, headers: reply.headers }
    )
  }

  private loginAnswer(account: Account) {
    return {
      user_id: account.userId,
      token: this.addSession(account.userId).token,
      expires_at: Date.now() + 3_600_000,
      created_at: Date.now(),
      kdf: {
        algo: 'argon2id',
        salt: account.kdfSalt,
        hkdf_salt: account.hkdfSalt
      },
      wrapped_mk: account.wrappedMk,
      key_id: account.keyId ?? null
    }
  }

  private answerPin(method: string, id: string, body: Body): Reply {
    const ok: Reply = { status: 200, body: { ok: true } }
    if (method === 'DELETE') {
      this.pins.delete(id)
      return ok
    }
    if (method === 'PUT') {
      this.pins.set(id, { proof: body.proof, share: body.share, failed: 0 })
      return ok
    }
    const pin = this.pins.get(id)
    if (!pin) return error(404, 'PIN not set')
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
    if (current) this.history?.push({ etag: 'etag', ...current })
    const version = (current?.version ?? 0) + 1
    const saved = {
      ...next,
      version,
      etag: version === 1 ? 'etag' : `etag-${version}-${next.nonce}`
    }
    this.manifests.set(userId, saved)
    return saved
  }

  private answerHistory(path: string, current?: Manifest): Reply {
    if (!this.history) return error(404, 'Not found')
    const [, , route, number] = path.split('/')
    if (!number) {
      const versions = this.history.toReversed().map((entry) => ({
        version: entry.version,
        etag: entry.etag,
        size: entry.ciphertext.length,
        created_at: Date.now() - 60_000,
        replaced_at: Date.now()
      }))
      return { status: 200, body: { versions } }
    }
    const found = [...this.history, ...(current ? [current] : [])].find(
      ({ version }) => version === Number(number)
    )
    if (route === 'lineage') {
      return {
        status: 200,
        body: { etag: found ? (found.etag ?? 'etag') : null }
      }
    }
    return found
      ? { status: 200, body: found }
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
      case 'POST /auth/prelogin':
        return {
          status: 200,
          body: byLogin?.password
            ? { auth_scheme: 1, salt: null }
            : { auth_scheme: 2, salt: byLogin?.kdfSalt ?? btoa('f'.repeat(32)) }
        }

      case 'POST /auth/register': {
        if (byLogin) return error(409, 'Login already exists')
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
            : { user_id: account.userId }
        }
      }

      case 'POST /auth/login':
        if (!byLogin) return error(401, 'Invalid credentials')
        if (body.password !== undefined && !byLogin.password) {
          return error(409, 'This account uses a newer login.')
        }
        if (
          body.password !== undefined
            ? body.password !== byLogin.password
            : !byLogin.authKey || body.auth_key !== byLogin.authKey
        ) {
          return error(401, 'Invalid credentials')
        }
        return { status: 200, body: this.loginAnswer(byLogin) }
    }

    if (!user || !session) {
      return error(401, 'Invalid session', this.ended.get(token ?? ''))
    }
    if (route === 'POST /auth/refresh') {
      session.token = `${user.userId}.${++this.tokens}`
      session.tokenExpired = false
      return {
        status: 200,
        body: { token: session.token, expires_at: Date.now() + 3_600_000 }
      }
    }
    if (session.tokenExpired) return error(401, 'Expired', 'token_invalid')
    const isOther = (s: Session) =>
      s.userId === user.userId && s.id !== session.id
    if (route.startsWith('DELETE /auth/sessions')) {
      return error(403, 'Update the extension')
    }
    const pinRoute =
      /^(PUT|POST|DELETE) \/pin\/([\w-]{16,64})(\/unlock)?$/.exec(route)
    if (pinRoute) return this.answerPin(pinRoute[1], pinRoute[2], body)

    const manifest = this.manifests.get(user.userId)
    if (/^GET \/vault\/(history|lineage)/.test(route)) {
      return this.answerHistory(route.slice(4), manifest)
    }
    switch (route) {
      case 'POST /auth/upgrade':
        if (body.password !== user.password) {
          return error(403, 'Invalid credentials')
        }
        if (!user.wrappedMk) return error(409, 'Unlock the vault once')
        user.authKey = body.auth_key
        delete user.password
        return { status: 200, body: { ok: true } }

      case 'POST /user/wmk':
        if (user.wrappedMk) return error(409, 'Already set')
        user.wrappedMk = body.wrapped_mk
        return { status: 200, body: { ok: true } }

      case 'POST /auth/password':
        if (!user.authKey) return error(409, 'Upgrade this account first')
        if (body.auth_key !== user.authKey) {
          return error(403, 'Invalid credentials')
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
        if (body.auth_key !== user.authKey) {
          return error(403, 'Invalid credentials')
        }
        if (body.previous_key_id !== (user.keyId ?? null)) {
          return error(409, 'Changed by another request')
        }
        const next = body.manifest as unknown as Manifest
        if (
          !manifest ||
          body.etag !== (manifest.etag ?? 'etag') ||
          next.version !== manifest.version + 1
        ) {
          return error(409, 'The vault was changed', 'vault_changed')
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
        this.pins.clear()
        this.endSessions((s) => s.userId === user.userId)
        return {
          status: 200,
          body: { ...this.loginAnswer(user), manifest_etag: etag }
        }
      }

      case 'POST /auth/delete':
        if (!user.authKey) return error(409, 'Upgrade this account first')
        if (body.auth_key !== user.authKey) {
          return error(403, 'Invalid credentials')
        }
        this.endSessions((s) => s.userId === user.userId, 'account_deleted')
        this.manifests.delete(user.userId)
        for (const [login, account] of this.accounts) {
          if (account === user) this.accounts.delete(login)
        }
        return { status: 200, body: { ok: true } }

      case 'GET /auth/session':
        return { status: 200, body: { user_id: user.userId, valid: true } }

      case 'GET /auth/sessions':
        return {
          status: 200,
          body: {
            sessions: this.sessions
              .filter((s) => s.userId === user.userId)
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
        if (!user.authKey) return error(409, 'Upgrade this account first')
        if (body.auth_key !== user.authKey) {
          return error(403, 'Invalid credentials')
        }
        if (!body.session_id && !body.all_others) return error(400, 'Invalid')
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
        return { status: 200, body: { vault_id: user.userId } }

      case 'GET /vault/manifest':
        return manifest
          ? { status: 200, body: { etag: 'etag', ...manifest } }
          : error(404, 'No manifest')

      case 'PUT /vault/manifest':
        if (user.keyId && body.key_id !== user.keyId) {
          return error(403, 'The key of this vault changed')
        }
        if (manifest && !ifMatch) return error(409, 'If-Match header required')
        if (manifest && ifMatch !== (manifest.etag ?? 'etag')) {
          return error(409, 'Version conflict')
        }
        return {
          status: 200,
          body: this.overwrite(user.userId, {
            nonce: body.nonce,
            ciphertext: body.ciphertext
          })
        }
    }
    return error(404, 'Not found')
  }
}
