# Sanctuar Extension

React + WXT browser extension for encrypted bookmarks. Everything is encrypted client-side before reaching the API.

## Features

- **Client-side encryption**: Argon2id KDF + XChaCha20-Poly1305 + HKDF-SHA-256
- **Local API integration**: Default `http://127.0.0.1:3500`
- **Vault sync**: Optimistic concurrency with ETag support
- **Vault history**: Settings → History shows earlier versions of the vault and restores one. Restoring saves it as a new version, so it can be undone (`lib/vaultHistory.ts`). How long they are kept: `packages/api/README.md`, "Vault history"
- **Bookmark & tag management**: Encrypted storage with metadata
- **Trash**: deleted bookmarks stay in the encrypted vault for 30 days (`lib/trash.ts`), less if the vault runs out of room. Extensions from before the trash empty it when they save, and leave the bookmarks alone
- **Export and import**: one HTML file that browsers import too. An import into Sanctuar brings back titles, addresses, notes, descriptions, tags, collections, pins, dates and which bookmarks are hidden. Icons, tag colors, unused tags and the manual order are not in the file. Format: `lib/bookmarkExport.ts`

## Requirements

- pnpm (workspace manager)
- Node.js 18+
- Running Sanctuar API (`packages/api`) on `http://127.0.0.1:3500` or your configured host
- Firefox Nightly or Firefox ZEN for unsigned builds (Chrome/Chromium unsigned not yet tested)

## Install dependencies

From the repo root (preferred):

```bash
pnpm install
```

Or from `packages/extension` if you are working only here:

```bash
pnpm install
```

## Development

```bash
pnpm run dev            # Chrome/Chromium target
pnpm run dev:firefox    # Firefox target
```

## Build & package

```bash
pnpm run build              # Chrome build
pnpm run build:firefox      # Firefox build
pnpm run build:prod         # Chrome production build
pnpm run build:firefox:prod # Firefox production build

pnpm run zip                # Chrome ZIP
pnpm run zip:firefox        # Firefox ZIP
pnpm run zip:firefox:prod   # Firefox production ZIP
```

ZIP outputs can be loaded directly into browsers for testing or side-loading.

## Configure the API URL

1. Start the API (`packages/api`, defaults to `http://127.0.0.1:3500`).
2. Install/load the extension (see Firefox instructions below).
3. Open extension settings → set API URL (if different from default) → save.

## Firefox loading without the Add-on Store

1. Visit `about:config` and accept the warning.
2. Set `xpinstall.signatures.required` to `false`.
3. Open `about:addons` → gear icon → “Install Add-on From File…” → select the ZIP (or unpacked dir).

## Usage flow

1. Ensure the API is running and reachable.
2. Load the extension.
3. Register a new account (gets KDF params, wraps your master key).
4. Log in and start adding bookmarks/tags; everything is encrypted before leaving the browser.

## Security

- **KDF**: Argon2id (512 MiB, 3 iterations) derives the User Encryption Key
- **Sign-in**: the server gets a login key derived from the UEK, never the password. Accounts from older versions send their password at the next sign-in, which switches them automatically, but never over plain HTTP to another machine. Protocol: `packages/api/README.md`, "Login keys"
- **Password change**: Settings → Security. The vault gets a new key too, so the old password opens nothing that is saved later. Earlier versions in the history still open, and the PIN is removed: set a new one, as the old one could be found with the old password and an old copy of the browser profile. Other devices must sign in again, and set their PIN again
- **On this device**: bookmarks are on disk only encrypted. The vault key stays in memory (`storage.session`), so closing the browser locks the vault
- **Icons**: showing bookmarks contacts no site. Icons are stored in the vault as small images. In Chrome, which only gives the address of an icon, they come from the icons that Chrome itself remembers, also for bookmarks without a stored image. Only Refresh in the popup loads the page and its icon (`lib/icons.ts`)
- **PIN**: unlocks after an auto-lock or a browser restart. The server holds half of what is needed and deletes it after 3 wrong PINs, so a copy of the browser profile only allows a few tries (`packages/api/README.md`, "PIN unlock"). After a restart it needs the server
- **Access to websites**: not asked for when installing. The page that the popup is opened on can be read through `activeTab`, and the API allows extensions itself (CORS). Only Refresh on a bookmark whose page is not open needs more, and the browser asks for it at the first click (`lib/siteAccess.ts`). `tabs` is for "Save all tabs" and the badge on saved pages. A server behind a proxy that removes the CORS headers no longer works
- **Auto-lock**: after 20 minutes without activity by default, with or without a PIN (`lib/idleLock.ts`). Typing, clicking, scrolling and moving the mouse in the popup or the library count as activity. Without a PIN, the password alone opens the vault again, also offline and without being sent (`components/parts/PasswordUnlock`). Sessions of earlier versions ask for the full sign-in once, as that is what switches older accounts to a login key. What was typed in a form but not saved is lost when the vault locks
- **Active sessions**: Settings → Security lists the signed-in devices and signs them out, which needs the password (`lib/signOutDevices.ts`). A device notices at its next request, which an open browser makes every 5 minutes (`lib/sessionCheck.ts`): it returns to the sign-in form, which says why, and erases its copy of the vault (`lib/sessionEnd.ts`). The PIN works again after the next sign-in, except one set up by an earlier version, which is erased too because it does not need the server. Until then, while offline for example, that copy can still be opened if it was left unlocked, or with the PIN, but only until the browser closes (or longer with such an earlier PIN)
- **Maximum session length**: 180 days after signing in, the server asks for the password again. What is open stays open, with a notice that changes cannot be saved until then, and the copy on this device stays for 30 more days
- **Unknown session**: if the server refuses the session without saying why, as with an empty or older database, nothing is erased. The sign-in form makes way for a screen that opens the copy on this device with the password or PIN, to export it (`components/parts/KeptCopy`), and a sign-in that would replace that copy with something else is stopped (`lib/localCopy.ts`). Only the coded answers in `lib/sessionEnd.ts` erase anything
- **Vault that does not open**: someone with a stolen session can overwrite the vault on the server, but not with something that opens. Signing in, unlocking and saving then lead to a notice with a Repair button, which brings back the latest version that opens, from the history or from this device
- **Account deletion**: Settings → Security, with the password. Local data goes only after the server confirmed it (`lib/deleteAccount.ts`). A new storage key that holds something about an account must be added to `clearAccountStorage()` in `lib/vaultLock.ts`
- **Master key**: Generated client-side, wrapped with UEK; only ciphertext/nonces sent to API
- **Session handling**: JWT refresh with background scripts (`entrypoints/lib/background/`)

---

Built with [WXT](https://wxt.dev).

## License

MIT
