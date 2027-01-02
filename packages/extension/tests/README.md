# Extension tests

Vitest and Testing Library, in a pretend browser (happy-dom). There are two projects:

| Project    | What runs                                                | Use it for                                                                                 |
| ---------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `journeys` | The real extension **and the real API**, with its limits | What a user does, from creating an account to deleting it                                  |
| `unit`     | One screen, hook or function, with a fake server         | What a journey cannot reach: older servers, attacks, backups, exact timing, pure functions |

Start with a journey. The sign-up bug fixed in `2a74bd6` passed every unit test, because the fake server had no limit on tries and the real one has.

## Run

```bash
# From packages/extension
pnpm test               # everything
pnpm test:journeys      # needs Bun and the dependencies of packages/api
pnpm test:unit
pnpm test:watch
pnpm vitest run tests/journeys/trash.test.ts   # one file

# From the root of the repository
pnpm test:ext
```

An error in the console fails the test, and so does a warning of React such as "not wrapped in act". If the app should report one, say so with `expectConsoleError(/text/)`.

## Journeys

Each file starts its own API with Bun (`packages/api/tests/journeys/server.ts`): a free port, a new database in memory, and the real routes and limits. It never uses a `.env` file or a server that is running already.

| File                                         | The user                                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `create-account`                             | signs up in the popup or the library, mistypes, has to wait, loses the connection  |
| `sign-in`                                    | signs in and out, stays away for a month, is signed out from elsewhere             |
| `lock-and-pin`                               | comes back to a locked vault, sets, mistypes and removes a PIN                     |
| `popup`                                      | saves the page in front, all tabs, blank bookmarks                                 |
| `bookmarks`, `collections-and-tags`, `trash` | adds, changes, moves, finds, deletes and restores                                  |
| `import-and-export`, `settings`, `history`   | uses the settings                                                                  |
| `two-devices`                                | changes the vault on two devices, offline, or without an answer                    |
| `account`                                    | changes the password, signs out devices, has an older account, deletes the account |

`fake-server.test.ts` is no journey: see [The fake server](#the-fake-server).

### How to write one

```ts
it('a bookmark saved here is on my other device', async () => {
  const sam = await openBrowser()
  const library = await createAccount('library', { login })
  await addBookmark(library, { title: 'Recipes' })

  const other = await onAnotherDevice({ login })
  await expectListed(other, 'Recipes')
})
```

- Do and check what a user can: press, type, read. Ask the server (`server.rows`) only for what nobody can see, such as "the PIN is gone there too".
- `support/steps.ts` has the steps, `support/browser.ts` the browser: `restart()`, `setOnline(false)`, `trouble('PUT /vault/manifest', 'lost')`, tabs, downloads.
- Use a new login in each test: the tests of a file share a server.
- Time only passes with `wait(ms)`, in the browser and on the server. Timers do not notice: after that, call `runBackground()` for what the background does by itself, or `stayIdle(ms)` for both.
- `openBrowser('firefox')` has what Firefox has: no alarms, and timers in the background instead.
- Each browser has its own address, so the limits per address are real. Do not switch them off: if a test needs more tries, the user would too.
- One browser is in front at a time: `switchTo(browser)`. Two of them cannot both have a dialog open.

## Unit tests

| Path                        | Focus                                                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `auth/`, `unlock/`          | Sessions that end or are unknown, older accounts and servers, the new vault key, lost answers                                     |
| `manifest/`                 | What stays on disk and in memory, stolen sessions, restored backups                                                               |
| `bookmarks/`, `components/` | Lists, dialogs and forms in detail                                                                                                |
| `crypto/`                   | Encryption and PINs. `vault-compatibility.test.ts` has fixed vectors at the full Argon2id cost: existing vaults must keep opening |
| `lib/`                      | Merging, saving, icons, sizes, addresses                                                                                          |

Helpers, in `helpers/`:

- `app.tsx`: `authenticate('register')`, `openPage(<App />)`
- `device.ts`: what the browser holds: `session()`, `keystore()`, `localCopy()`
- `library.tsx`, `manifest-provider.tsx`: the list of bookmarks without a server
- `drag.ts`: what a dragged thing carries
- `chrome-storage.ts`: `closeBrowser()` empties what is only in memory
- `manifest.ts`, `fixtures.ts`: bookmarks, collections, sessions

### The fake server

`helpers/fake-auth-server.ts` answers like the API, and can also do what the real one does not: be older, lose its database, or fail at a chosen moment (`server.override`). `journeys/fake-server.test.ts` sends the same requests to both and compares the answers. After a change of a route, change the fake too, and add the request there.

It does not compare refused input (400), too large requests (413) and most limits. The fake has the limit for signing up and in only as `triesLeft`.

`helpers/fake-vault.ts` only has the vault routes, for tests of `saveManifest` and the history without a page.
