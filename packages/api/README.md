# Sanctuar API

Local-only, encrypted bookmarks backend. Stores only ciphertext in SQLite via Drizzle.

## Features

- **Local-only**: Binds to `127.0.0.1:3500` by default
- **Dual session model**: Short-lived access tokens (JWT) + long-lived server sessions (PIN unlock after offline)
- **JWT sessions**: Revocation support; refresh extends server session
- **Rate limiting**: 5 auth attempts/min per IP; sign-ins also limited per login, except from addresses the owner uses; refresh limited per session
- **Optimistic concurrency**: ETags/If-Match on manifests and items
- **Vault history**: earlier versions of the vault are kept for up to 31 days, [encrypted](#vault-history)
- **Encrypted storage**: Bookmarks and the master key are stored encrypted. Accounts with a [login key](#login-keys) never send their password. Older accounts do until they are switched, and the password can unwrap the master key

## Requirements

- Bun (runtime + package manager)
- SQLite (file-based; `sqlite.db` by default)
- Optional: pnpm if you prefer workspace installs from the repo root

## Quick start (from `packages/api`)

```bash
# 1) Install dependencies
bun install

# 2) Create .env with database path and JWT secret
echo "DATABASE_URL=sqlite.db" > .env
bun run generate:secret | grep '^JWT_SECRET=' >> .env

# 3) Run migrations
bun run db:migrate

# 4) Start the API (hot reload)
bun run dev
```

Defaults: `HOST=127.0.0.1`, `PORT=3500` → `http://127.0.0.1:3500`.

## Configuration

Set these in `.env` (or `.env.production` for prod):

```bash
DATABASE_URL=sqlite.db
JWT_SECRET=hex-encoded-32-bytes-secret   # use bun run generate:secret
HOST=127.0.0.1                           # optional
PORT=3500                                # optional
TRUSTED_PROXIES=127.0.0.1                # optional, see below
```

**Behind a reverse proxy, set `TRUSTED_PROXIES`** to the address the proxy connects from (comma-separated IPs or CIDR ranges, e.g. `127.0.0.0/8`). The proxy must add the client address to `X-Forwarded-For`. Without this setting the header is ignored, because any client can send it, and everyone behind the proxy shares one rate limit of 5 login attempts per minute.

Session timing is defined in `src/config/index.ts` (not env vars today):

| Setting | Default | Purpose |
|---------|---------|---------|
| `jwt.expiresIn` | `1h` | Access token (JWT) lifetime returned as `expires_at` on login/refresh |
| `jwt.sessionExpiresIn` | `30d` | Server session in DB; gates `POST /auth/refresh` after long offline |

## Scripts

```bash
bun run generate:secret   # prints JWT_SECRET=... line

# Migrations
bun run db:generate       # create a new migration from schema
bun run db:migrate        # apply migrations
bun run db:generate:run   # generate and immediately apply

# Dev and tests
bun run dev               # start API with hot reload
bun run compile           # type check
bun test                  # run full test suite
bun run test:watch        # watch mode
bun run test:auth         # auth routes + JWT unit tests only
bun run test:unit         # libs unit tests only
```

## Authentication model

The extension uses two related expirations:

1. **Access token** (JWT, ~1 hour) — sent as `Authorization: Bearer`. Required for vault/bookmark routes. Expires quickly; client refreshes while active.
2. **Server session** (~30 days in DB) — keyed by JWT `jti`. Survives access token expiry so `POST /auth/refresh` still works after the browser was closed for hours/days (PIN unlock flow).

```text
Login / refresh
  → returns token + expires_at (access token expiry, ~1h)
  → DB row expires_at (server session, ~30d)

Protected API calls (vault, bookmarks, …)
  → requireAuth: valid, non-expired JWT + non-revoked DB session

POST /auth/refresh
  → requireAuthForRefresh: expired JWT allowed if signature valid
  → DB session must exist, not revoked, expires_at > now
  → new access token + extended DB session

POST /auth/logout
  → same check as refresh, so an expired access token still ends the session
```

A 401 about the token or session has a `code` that says what the device should do:

| `code` | Meaning | What the extension does |
|--------|---------|-------------------------|
| `token_invalid` | The access token expired | Refreshes it, then repeats the request. It also tries that for a 401 without a code, as earlier versions of the server sent none here |
| `session_revoked` | Signed out from another device, or the password changed | Erases its copy of the vault and shows the sign-in form, which says why. The PIN works again after signing in, unless an earlier version set it up |
| `session_expired` | Not used for 30 days | Same |
| `session_too_old` | In use, but started more than 180 days ago | Keeps its copy and what is open, and asks the user to sign in again |
| `account_deleted` | The account was deleted | Erases everything about the account |
| none | The session is unknown, for example after restoring an older backup | Erases nothing, says so, and lets the user open and export its copy: see below |

Only `session_revoked`, `session_expired` and `account_deleted` erase anything. `token_invalid` in the answer to `/auth/refresh` itself, as from a server with another `JWT_SECRET`, counts as no code.

**A server that does not know the session** may have an empty or older database, so the device may hold the last copy of the vault. The extension then marks the session as unknown and keeps its encrypted copy:

- **Opening it** needs no server: the password last used on the device always works, and the PIN until the browser closes (an older PIN that never needed the server also works after that). What is open stays open.
- **Signing in again** replaces the copy only if the server has the same version of the vault or a later one, under the same key. Otherwise, as with an empty or re-created account, the sign-in stops before anything is stored or uploaded, and the user exports or deletes the copy first. Creating an account stops the same way.
- **If an older database still knows the session**, there is no 401 at all. Signing in or unlocking with the PIN then goes on with the newer copy, and the next change is merged and saved to the server. If other devices have already saved more versions than this one had seen, the copy is merged right away (see [Restoring a backup](#restoring-a-backup)). If that database has no vault for the account, nothing can be saved to it, but the copy stays and can be exported.
- **If the server knows the session again**, for example once the right database is back, everything goes on as before.

A database restored from a backup more than 30 days old can answer `session_expired` for a device that was in use since, and that device then erases its copy. Export the bookmarks on one device before restoring such a backup.

Servers from before these codes never send one, so they never make a device erase its copy. A device that was signed out there by a password change also shows this message, and keeps its encrypted copy until its user signs in again or deletes it. The last password used on that device still opens it. Update the server to have such devices erased.

**Maximum length:** a session ends 180 days after the login, however much it is used (`sessionMaxAge` in `src/config`), so that a stolen token cannot be renewed forever. The next sign-in works like the one for an unknown session: it merges what only this device has, or stops before replacing it. Extensions from before this code treat it like a 401 without one. A device that was also unused for 30 days gets `session_expired`, and erases its copy.

**Clean-up:** when it starts and once a day, the server deletes sessions that expired more than 365 days ago (`src/services/session-cleanup.service.ts`). They are not deleted sooner because a device whose session is missing gets a 401 without a code, and would keep a copy that it should erase.

### Active sessions

`GET /auth/sessions` lists the sessions a user can still use. For each one the server stores the browser and system as one word each (such as "Firefox" and "Linux", see `src/libs/device.ts`), and when it was created and last used. It does not store the User-Agent header or the IP address. "Last used" is the last login or refresh, so it can be an hour old for a device in use.

`POST /auth/sessions/end {auth_key, session_id}` ends another session, and `{auth_key, all_others: true}` all others. Like a password change, this needs the login key (scheme 2 only, and the same rate limit): with a stolen session alone, a thief could otherwise keep the owner signed out. The current session needs no proof to end itself, with `POST /auth/logout`. Earlier versions used `DELETE /auth/sessions` and `DELETE /auth/sessions/:id` without it. Those answer 403 now, and must not be removed: the extension took a 404 for "already signed out".

The ended device is refused at its next request. Until then, while it is offline, it can still open the copy of the vault it has, but only until its browser closes: after that, a [PIN unlock](#pin-unlock) needs the server (except with a PIN set up before the server held half of it, until its first unlock online). Its row in `device_pins` stays, because only a valid session can use it.

### Deleting an account

`POST /auth/delete {auth_key}` needs the login key again, like a password change (scheme 2 only, and the same rate limit). It deletes the user, sessions, PIN shares, vaults, manifests and all items in one transaction.

- **What stays:** the random user ID and the date, in `deleted_accounts`. It is how the other devices learn that they have to erase their copy. An account that is merely missing does not have that effect, for example after the server was started with an empty or older database. The devices then keep their copy, which can still be opened and exported (see [Authentication model](#authentication-model)). Each device also keeps a hash of the login, which protects the password at a later sign-in (`login_key_account` in the extension).
- **Backups** made before the deletion still contain the account. SQLite also leaves the (encrypted) bytes of deleted rows in the file until they are overwritten; `VACUUM` removes them.
- **Foreign keys are not enforced:** SQLite ignores them unless a connection asks for it, and this API does not, so no `ON DELETE CASCADE` in the schema has any effect. A new table with user data must be added to `deleteUserAccount()`. The test in `tests/routes/auth/account.test.ts` fails if it is forgotten. (Turning enforcement on breaks deletes: `bookmark_tags` references `tags.tag_id`, which is not unique on its own.)

### Login keys

An account has one of two auth schemes (`users.auth_scheme`):

| Scheme | The client sends | The server stores |
|--------|------------------|-------------------|
| 1 (older) | The password | Argon2id hash of the password |
| 2 | A login key derived from the password | SHA-256 of the login key |

With scheme 2 the server never receives the password. The client derives the login key from the key it already makes to open the wrapped master key:

```text
UEK       = Argon2id(password, kdf_salt, 512 MiB, t=3, p=1, 32 bytes)
login key = HKDF-SHA256(ikm = UEK, salt = none, info = "VAULT/AUTH v1", 32 bytes)
```

`tests/libs/login-key.test.ts` has a test vector. A client that derives something else locks its users out.

```text
POST /auth/prelogin {login}
  → scheme 2: {auth_scheme: 2, salt}   → derive the login key, then POST /auth/login {login, auth_key}
  → scheme 1: {auth_scheme: 1, salt: null}
  → unknown login: same answer as scheme 2, with a salt that never changes

POST /auth/register {login, auth_key,          new account, scheme 2. Also logs in: the answer is
                     kdf_salt, hkdf_salt}       that of a login, without a token if that part failed

POST /auth/upgrade {password, auth_key}        scheme 1 → 2, after a password login
POST /auth/password {auth_key, new_auth_key,   new password, scheme 2 only
                     new_kdf_salt, wrapped_mk}  → like a login; all earlier sessions end
POST /auth/rekey                               the same with a new vault key, see below
POST /auth/delete {auth_key}                   delete the account, scheme 2 only
```

Rules for clients:

- Before `POST /auth/upgrade`, check that the derived UEK opens `wrapped_mk`. A login key made from a wrong salt locks the user out for good.
- Never send the password just because `prelogin` says scheme 1: a hostile server could say so. Never do it for an account known to use scheme 2, nor over plain HTTP to another machine. The extension does not ask the user, so a device that has never signed in to the account can still be tricked, until password logins are removed.
- Check that the new UEK opens the new `wrapped_mk` before `POST /auth/password`, with the same additional data as the first one (`constructAadWmk` in the extension). The server cannot check this, and accepts a key that nobody can open.
- `hkdf_salt` stays the same when the password changes. The vault keys are derived with it.
- After a lost answer to `POST /auth/password`, call `prelogin` again, because the salt may be the old or the new one. Then log in with the new password, and if that fails with the old one.
- After a lost answer to `POST /auth/register`, a retry gets a 409. Log in with the same password instead: `prelogin` returns the salt that was stored.

**Updating the server:** back up the database, then run `bun run db:migrate` before starting the new version. Existing accounts stay on scheme 1 and older extensions keep working for them, but cannot create accounts any more. Once an account uses scheme 2, older versions of the server and the extension cannot log in to it. Update the server before the extension: this version of the extension cannot log in to a server without `/auth/prelogin`.

**Restoring a backup** made before an account was switched: the server says scheme 1 again, which looks the same as a server trying to get the password. So the extension refuses to sign in on every device that used the login key. If you restored the backup yourself, remove the extension from the browser and install it again.

### Vault key

Someone who learned the old password may have the key of the vault (MAK). `POST /auth/rekey` changes the password and that key together, so that they cannot read what is saved from then on, even from a copy of the database:

```text
POST /auth/rekey {auth_key, new_auth_key, new_kdf_salt,   as POST /auth/password
                  wrapped_mk,                             a NEW master key
                  etag, manifest: {version, nonce, ciphertext},   the vault, encrypted with the new key
                  key_id, previous_key_id, old_keys}
  → like a login, and manifest_etag
  → 409 with code "vault_changed": another device saved meanwhile. Start over
GET  /vault/keys  → {key_id, old_keys}, both null until the key has changed
```

- **One transaction**: login, wrapped master key, vault, earlier keys, the PINs of all devices and all sessions change together, or nothing does. So a lost answer is the same as for `POST /auth/password`.
- **`key_id`** is `HKDF-SHA256(MAK, info = "VAULT/KEY-ID v1")`, 16 bytes. Login answers include it. Once an account has one, `PUT /vault/manifest` needs the same `key_id` in the body (403 otherwise), so that no device goes on with the old key.
- **`old_keys`** is a list of `{mak, until}`, encrypted with a key made from the new MAK. It opens the versions in the history up to version `until`, and nothing later. Losing this column makes versions from before the change unreadable. A client must read it before each change and send all of it again.
- A hostile server that also has an old key can make up an earlier version, and have it offered when a vault is repaired or restored. It cannot make up the current one.
- It does not help for what the old key could already open: the versions from before the change, in the history or in an old backup.

The extension uses it whenever it can. It changes only the password if the server does not have the route, or if the vault does not open and has to be repaired first.

**Updating the server:** run the migration (`0009_vault_key`), which adds two empty columns to `users`. An extension without support for it can change the password as before, but once the key of an account has changed, it can read the vault and not save to it. Do not go back to an older server after that: it lets such an extension save with an old key.

### PIN unlock

A browser with a PIN opens the vault after a restart without the password. The PIN has only 6 digits, so the server holds half of what is needed:

```text
P     = Argon2id(PIN, salt)            salt: 32 random bytes that never leave the device
proof = HKDF-SHA256(P, info = "VAULT/PIN-PROOF v1")
key   = HKDF-SHA256(P + share, info = "VAULT/PIN-KEY v1")    opens the vault key stored on the device

PUT    /pin/:id {proof, share}     set or replace, `id` is chosen by the device
POST   /pin/:id/unlock {proof}     → {share}, or 403 {details: {attempts_left}}
DELETE /pin/:id
```

The third wrong PIN in a row deletes the share, and only the password opens the vault on that device. A copy of the browser profile does not allow trying PINs without the server. With its session token it gets those three tries, or two between the owner's own unlocks, until that session ends. The server cannot try PINs without the salt. Someone who has both the database and the browser profile can.

After **30 days** without a successful refresh (or explicit logout), the user must log in with password again.

### Vault history

Every save that replaces the vault's manifest moves the replaced one to `manifest_history`, unchanged and encrypted. The server cannot read it. Settings → History in the extension lists these versions, opens them on the device and restores one by saving its content as a new version. So restoring also goes into the history, and can be undone.

**What is kept** (`src/libs/history-retention.ts`, UTC, checked at each save):

| Versions | For |
|----------|-----|
| The 10 latest | Any age |
| The one that was current at each full hour | 1 day after it was replaced |
| The one that was current at 0, 6, 12 and 18 o'clock | 7 days |
| The one that was current at midnight | 30 days |

Each period has one interval added, so 31 days at most. That is never more than 98 versions: under 500 MB for a vault at the 5 MB limit, and about 25 MB for one of 256 KB. A save is never refused because of the history. Each save also adds about 200 bytes to `manifest_lineage`, which are never removed. SQLite does not shrink the file when versions are removed, but reuses the space; `VACUUM` shrinks it.

**Against a stolen session token.** With a token, but without the vault key, someone can overwrite the vault with something that nobody can open, as often as they like, then sign out every device, which makes them erase their copies. They cannot get rid of the good versions:

- No route deletes history. Only deleting the account does, which needs the login key.
- What was current at a past hour or midnight stays so, whatever is saved later. The most that can be lost is what was saved in the last hour if it is noticed within a day, the last 6 hours within a week, or the last day within 30 days. After that the good versions are gone.
- A manifest that was saved before is refused (400), so an old version cannot be passed off as the current one. Clients encrypt with a new nonce each time and never run into this. It does not cover versions from before the history existed.

When the vault does not open after signing in, the extension says so and offers to repair it with the latest version that does, merged with the copy on the device if that has something else. Changing the password ends the session of whoever did this. Update the extension on all devices before repairing: an older one removes the note in the vault that tells other devices what the repaired version lacks, and a device that was offline can then lose what only it had.

**After a password change** earlier versions still open, with the [earlier keys](#vault-key).

**Updating the server:** back up the database, then run the migration (`0008_vault_history`) before starting the new version. It only adds two empty tables. The history starts with the vault as it is at the next save. Older extensions keep working, and add to the history too. The new extension works with an older server, but without the history.

### Restoring a backup

A backup brings back an older vault with a lower version number. The devices then have bookmarks that the server lacks, which nobody deleted. An extension recognizes this, keeps them and saves them to the server at its next change:

- The server's version is lower than, or the same as, the one it last saw, but with another ETag.
- Or other devices have saved since, and the number is higher again. Then it asks `/vault/lineage/:version` for the ETag of the version it last saw. Another one means that the server went back in time. None means that the version was replaced before the server kept these records, which is normal.

If the password was changed after the backup, the server wants the one from before again, and has the vault key from before. The copy on a device is kept, but is not merged: open it with the new password where the extension offers it, export it, then sign in with the old password and import it.

What was deleted after the backup was made comes back from such a device too. Extensions from before this only notice the first case: update them before restoring a backup.

## Storage model

| Table | Data |
|-------|------|
| `users` | Auth scheme, Argon2id hash or login key hash, KDF/HKDF salts, wrapped master key, earlier vault keys (encrypted) |
| `server_secrets` | Random secret for the salts that `prelogin` returns for unknown logins |
| `sessions` | JWT `jti`, session expiry, revocation timestamp, browser and system name, last use |
| `deleted_accounts` | Random user ID and deletion date of deleted accounts |
| `device_pins` | Per browser with a PIN: hash of the proof, share, wrong attempts |
| `vaults` + `manifests` | Encrypted manifest blob with ETag + version |
| `manifest_history` | Earlier manifests, encrypted as they were |
| `manifest_lineage` | Version, ETag and hash of every manifest saved since this table exists |
| `bookmarks`, `tags`, `bookmark_tags` | Nothing. Their routes were removed, as no extension ever used them: everything is in the manifest. The tables stay because an older API needs them to delete an account |

All data is base64-validated and size-bounded (manifest 5 MB).

## Security

- **Auth hashing**: Server-side Argon2id (128 MiB, 3 iters) for password verification; older hashes are upgraded at login. At most 256 MiB is used by concurrent hashes (one 512 MiB hash at a time for accounts not upgraded yet, with two more waiting at most), then requests wait, then get a 503. Checking such an older hash brings the process to about 560 MiB for a second, right or wrong password, so `max_memory_restart` in `pm2.json` must stay well above that
- **Login keys**: accounts on scheme 2 never send their password (see [Login keys](#login-keys)). Accounts on scheme 1 send it until the extension switches them, which it does automatically at their next login
- **Wrapped master key**: `POST /user/wmk` can set it once. Only a password change replaces it, together with the salt and login key it belongs to
- **Body limits**: 16 KB on `/auth` endpoints with a body, 8 MB elsewhere, checked before parsing
- **Slow lines**: with a session, a request that holds the whole vault has 60 seconds plus its size at 8 KB/s to arrive. Bun closes all others after 10 seconds if they arrive at less than about 16 KB/s
- **Client KDF**: Argon2id (512 MiB, 3 iters) → UEK; master key wrapped client-side
- **Transport**: Loopback by default; adjust `HOST`/`PORT` to expose
- **Rate limiting**: Per IP (5/min) on register and login, and per IP on prelogin; per login on login (30/min from all IPs together); per session on refresh, on saving the vault (120/min), and on upgrade, password change and account deletion together, so that a stolen session cannot use up what its owner needs to end it
- **Known addresses**: an IP (a /64 for IPv6) where an account signed in or refreshed a token in the last 30 days is exempt from its limit per login, so that somebody else's wrong passwords cannot keep the owner out. The limit per IP still applies. At most 8 per account are kept, in memory only. A password change and signing out all other devices leave only the current one. From a new address the owner can still be blocked by someone who uses six or more IPs, and after a restart from any, until a device of the owner next refreshes its token or signs in from there. Someone who shares the owner's IP can find out that the account is used from there
- **JWT**: HS256; access tokens verified strictly; refresh allows expired access tokens within server session window

## Example usage (manual)

A login key cannot be made from a password with curl, so this uses a random one. Nobody can open such an account with the extension.

```bash
# Register
KEY=$(openssl rand -base64 32)
curl -X POST http://127.0.0.1:3500/auth/register \
  -H "content-type: application/json" \
  -d "{\"login\":\"alice\",\"auth_key\":\"$KEY\",\"kdf_salt\":\"$(openssl rand -base64 32)\",\"hkdf_salt\":\"$(openssl rand -base64 16)\"}"

# Login (access token ~1h, server session ~30d)
curl -X POST http://127.0.0.1:3500/auth/login \
  -H "content-type: application/json" \
  -d "{\"login\":\"alice\",\"auth_key\":\"$KEY\"}"

# Refresh (works with expired access token while server session is valid)
curl -X POST http://127.0.0.1:3500/auth/refresh \
  -H "authorization: Bearer <token>"

# Session info (requires non-expired access token)
curl -H "authorization: Bearer <token>" http://127.0.0.1:3500/auth/session

# Get vault metadata
curl -H "authorization: Bearer <token>" http://127.0.0.1:3500/vault
```

## Available routes

Base URL: `http://127.0.0.1:3500`

```text
# Auth
POST   /auth/prelogin
POST   /auth/register
POST   /auth/login
POST   /auth/upgrade           (requires Bearer token)
POST   /auth/password          (requires Bearer token)
POST   /auth/rekey             (requires Bearer token)
POST   /auth/delete            (requires Bearer token)
POST   /auth/logout            (Bearer token; expired access token OK if server session valid)
POST   /auth/refresh           (Bearer token; expired access token OK if server session valid)
GET    /auth/session           (requires Bearer token, non-expired)
GET    /auth/sessions          (requires Bearer token)
POST   /auth/sessions/end      (requires Bearer token and login key)
DELETE /auth/sessions          (always 403, for earlier extensions)
DELETE /auth/sessions/:id      (always 403, for earlier extensions)

# User
POST   /user/wmk               (requires Bearer token)

# PIN
PUT    /pin/:id                (requires Bearer token)
POST   /pin/:id/unlock         (requires Bearer token)
DELETE /pin/:id                (requires Bearer token)

# Vault
GET    /vault                  (requires Bearer token)
GET    /vault/manifest         (requires Bearer token)
HEAD   /vault/manifest         (requires Bearer token)
PUT    /vault/manifest         (requires Bearer token; If-Match for updates)
GET    /vault/keys             (requires Bearer token)
GET    /vault/history          (requires Bearer token; list, newest first)
GET    /vault/history/:version (requires Bearer token; one encrypted manifest)
GET    /vault/lineage/:version (requires Bearer token; its ETag, also once removed)
```

## Tests

Tests **never use `sqlite.db` or production data**:

- `bunfig.toml` preloads `tests/preload.ts` (sets `DATABASE_URL=:memory:` and test `JWT_SECRET`)
- Each route test file calls `createTestDatabase()` and `mock.module('…/database/db')` for an isolated in-memory DB
- `src/database/db.ts` refuses non-test URLs when `BUN_TEST=1` (e.g. `sqlite.db` from a stray `.env`)

No `.env` file is needed: the preload sets everything, and overrides `JWT_SECRET` and `DATABASE_URL` even if a local `.env` defines them. `bun run test` also reads an optional `.env.test`. Do not point tests at `.env` / `.env.production`.

```bash
bun test                  # full suite (from packages/api)
bun run test:auth         # auth routes + JWT helpers
bun run test:watch        # watch mode

# From repo root
pnpm test                 # API + extension
pnpm test:api             # API only
pnpm test:ext             # extension only
pnpm test:auth            # auth-related tests in both packages
```

Notable coverage:

- `tests/libs/jwt.test.ts` — access vs session TTL, `verifyToken` vs `verifyTokenForRefresh`
- `tests/routes/auth/refresh.test.ts` — refresh with expired JWT, DB session extension, revocation
- `tests/routes/protected-routes.test.ts` — every route that needs a session, read from the app, and how it refuses requests without one
- `tests/helpers/` — `api.ts` (the whole API on an empty database, with its real limits), `accounts.ts`, `manifest.ts`, `sessions.ts` (tokens that expired), `console.ts` (errors that a test expects)
- `tests/journeys/` — the API that the extension's user journeys run against, see `packages/extension/tests/README.md`

## License

MIT
