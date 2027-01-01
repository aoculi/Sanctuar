# Extension tests

Vitest + Testing Library. Chrome `storage.local` is mocked in memory (`tests/helpers/chrome-storage.ts`).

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
| `unit/unlock/unlock-state.test.ts` | Auto-lock, keystore vs PIN, stale lock flag |
| `unit/auth/auth-session-provider.test.tsx` | Provider integration with storage + refresh |
| `unit/auth/pin-screen-logout.test.tsx` | PIN screen logout: server revocation, offline |
| `unit/unlock/pin-unlock-offline.test.tsx` | Offline PIN unlock from the encrypted manifest |
| `unit/manifest/manifest-at-rest.test.tsx` | What stays on disk and in memory after a lock |
| `unit/lib/icons.test.ts`, `vault-size.test.ts` | Which icons are shrunk, and making a full vault fit |
| `unit/lib/storage.test.ts` | Atomic `setStorageItems` |
| `unit/crypto/vault-compatibility.test.ts` | Fixed vectors at full Argon2id cost: existing vaults must stay readable |
| `unit/crypto/*.test.ts` | Encryption, password unlock, PIN setup, unlock and lockout (light Argon2id) |
| `unit/components/collection-icons.test.tsx` | Every saved icon name keeps its icon |
| `integration/cold-start-flow.test.ts` | Long idle → PIN screen with session preserved |

## Adding tests

- Prefer pure functions in `src/lib/` (e.g. `authRouting.ts`, `sessionBootstrap.ts`) for table-driven cases.
- Seed storage with `seedChromeStorage()` from helpers.
- Mock `@/api/auth-api` when testing providers that call the network.
