# Extension tests

Vitest + Testing Library. Chrome `storage.local` and `storage.session` are mocked in memory (`tests/helpers/chrome-storage.ts`); `closeBrowser()` empties the second.

## Run

```bash
# From packages/extension
bun run test              # full suite
bun run test:watch        # watch mode
bun run test:auth         # auth, unlock, routing, integration only
bun run test:unit         # unit tests only

# From repo root
pnpm test:ext
pnpm test:auth            # API + extension auth-related tests
```

## Layout

| Path | Focus |
|------|--------|
| `unit/lib/auth-routing.test.ts` | Popup route decisions (login vs PIN vs bookmark) |
| `unit/lib/session-bootstrap.test.ts` | Session load, refresh, 401 + PIN, network errors |
| `unit/unlock/unlock-state.test.ts` | Auto-lock, keystore vs PIN, data left by earlier versions |
| `unit/auth/auth-session-provider.test.tsx` | Provider integration with storage + refresh |
| `unit/auth/sign-in.test.ts` | What is sent to the server on sign-in, sign-up and the switch to login keys |
| `unit/auth/sign-in-screen.test.tsx` | Same through the real sign-in and registration screens |
| `unit/auth/change-password.test.tsx` | Password change through the dialog: same vault, lost answers, stale sessions |
| `unit/auth/session-end.test.ts` | What a device erases, and keeps, when the server refuses its session |
| `unit/auth/unknown-session.test.tsx` | A server that does not know the session: the copy stays, opens, exports, and no sign-in replaces it |
| `unit/auth/account-security.test.tsx` | Settings > Security in the real page: account deletion, active sessions |
| `unit/auth/pin-screen-logout.test.tsx` | PIN screen logout: server revocation, offline |
| `unit/unlock/pin-unlock-offline.test.tsx` | Offline PIN unlock from the encrypted manifest, expired tokens |
| `unit/manifest/manifest-at-rest.test.tsx` | What stays on disk and in memory after a lock |
| `unit/bookmarks/export-import.test.tsx` | Export, then import into a new vault: every field, special characters, files of earlier versions and Firefox |
| `unit/lib/icons.test.ts`, `vault-size.test.ts` | Which icons are shrunk, and making a full vault fit |
| `unit/lib/storage.test.ts` | What goes to disk and what stays in memory |
| `unit/crypto/vault-compatibility.test.ts` | Fixed vectors at full Argon2id cost: existing vaults and PINs must keep working |
| `unit/crypto/login-key.test.ts` | Login key test vector, shared with the API tests |
| `unit/crypto/*.test.ts` | Encryption, password unlock, PIN setup, unlock and lockout (light Argon2id) |
| `unit/components/collection-icons.test.tsx` | Every saved icon name keeps its icon |
| `integration/cold-start-flow.test.ts` | Long idle → PIN screen with session preserved |

## Adding tests

- Prefer pure functions in `src/lib/` (e.g. `authRouting.ts`, `sessionBootstrap.ts`) for table-driven cases.
- Seed storage with `seedChromeStorage()` from helpers.
- Mock `@/api/auth-api` when testing providers that call the network.
