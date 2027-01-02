# Stop bookmark icons from filling the vault

_Date: 2027-01-01. Status: option B is built (`lib/icons.ts`, `shrinkIcons()` in `lib/vaultSize.ts`), not released._

## Decision

**Shrink every stored icon to a 32×32 WebP, still inside `Bookmark.picture`.** Icons already in a vault are converted during normal saves.

- An average icon goes from about 3,250 to 840 bytes, so a vault holds about 3,600 bookmarks instead of 1,300.
- The vault format and the API do not change, so older versions keep working.
- It depends on the merge rule from [PR 17](https://github.com/aoculi/Sanctuar/pull/17) (step 1 of the migration). Without it, deleted bookmarks can come back.

If vaults later get close to 3,600 bookmarks, move the icons to a separate encrypted blob. The shrinking is still needed then, so none of this work is lost.

## What Firefox really returns

Tested in Firefox 162 on Linux, headless with an empty profile. A small test extension made the same `tabs.query` call as `pageCapture.ts`.

- **`tab.favIconUrl` is always a `data:` URI when the page has an icon**, including when the page only has a `/favicon.ico`. All 106 public sites tested gave one.
- **Firefox does not resize icons and sets no limit.** A 7.8 MB PNG came back as 10.5 million characters, twice the whole vault. A page with such an icon could not be saved at all.
- Firefox converts JPEG and WebP icons to PNG, which makes them bigger. PNG, ICO and SVG keep their format.

| Length of `picture`, 106 sites | Characters |
|---|---|
| Median | 1,709 |
| Mean | 3,252 |
| 90% are below | 5,758 |
| Largest (airbnb.com) | 46,726 |

The 23 icons above 4,000 characters make up 62% of the total. At 2× screen scale the mean is almost the same (3,318).

Where `picture` is set today:

| Source | Value |
|---|---|
| Popup, and "save all tabs" | `tab.favIconUrl`, at any size |
| "Refresh" in the popup form | The icon URL found in the HTML, or a `data:` URI of any size if the page declares one inline |
| Import | Always empty |
| Editing a bookmark | Keeps the existing value |

## Options compared

"Fits" is the estimated number of bookmarks in 5,000,000 bytes. It assumes 550 bytes per bookmark without its icon (derived from the data-loss branch's estimates) and the icon sizes measured above. With no icons at all, about 9,100 would fit.

| | Fits | Existing vaults | Devices on an older version | What the server could learn |
|---|---|---|---|---|
| **Today** | 1,300 | – | – | The exact vault size at each save. A new bookmark adds its icon's size, which can hint at the site. |
| **A. Drop icons over 4,000 characters** | 2,800 | 22% of icons lost | Work. Dropped icons show as missing. | Less: large, recognisable sizes disappear. |
| **B. Shrink to 32×32 WebP** (chosen) | **3,600** | Converted, originals not kept | Work, and display the small icons | Less: added icon sizes vary from 0.2 to 1.4 KB instead of 0.2 to 47 KB. |
| **C. Store each distinct icon once in the manifest** | 1,800 to 3,000 | Needs a format change | **Lose every shared icon** (see below) | A little more: growth shows whether a bookmark's icon is new to the vault. |
| **B + C** | 4,400 to 5,800 | As C | As C | As C, with smaller sizes |
| **D. Separate encrypted icon blob** | 8,700 | Needs a format change, a new endpoint and a new table | Keep the references, but show no icon for moved ones | More: the number, time and size of icon saves, so when an icon new to the vault is added. |

The ranges for C assume 1.5 to 3 bookmarks per distinct icon. That ratio is a guess: no real vault was opened.

No option changes who can decrypt the vault. In all of them, icons stay encrypted with the same key as the bookmarks.

### Why not C

`normalizeManifest()` in `lib/manifest.ts` keeps only the five top-level fields it knows. An older version therefore drops an `icons` table when it loads the vault, and its next save deletes the table for every device. The new merge code also keeps only the server's copy of an unknown top-level field, so it would need its own merge rule.

### Why not D yet

It has the most room, but the icons and the bookmarks would be saved in two requests, and one can succeed without the other. It also needs clean-up of unused icons. If it is built, use **one** blob per vault. One blob per icon would show the server how many distinct icons there are and when each is added.

### Also considered

Compressing the manifest before encrypting it would help the text too, but older versions could not open the vault at all.

## How shrinking works

- Leave `http(s)` URLs, and `data:` icons of up to 1,000 characters, as they are.
- Draw other icons at 32×32 and store them as WebP, or as PNG if the browser cannot write WebP. Keep the original if it is smaller.
- Keep an icon that cannot be read as it is. It is dropped, without its bookmark, only when the vault would not fit otherwise. None of the 106 sites had one.
- Keep an SVG of up to 8,000 characters that changes its colours in dark mode (5 of the 106 sites), unless the vault is over its limit. A copy made in dark mode could be invisible in light mode.
- The "vault is full" notice counts large icons at their shrunk size, because the next save shrinks them.

32 pixels is enough: the list shows icons at 16 pixels and the form at 20.

Tested on the same 106 icons in Firefox:

- 69 are converted. The largest result is 1,383 characters, and random noise, the worst case, gives about 2,500.
- All 48 of the largest icons were checked by eye and remain recognisable.
- 1,060 conversions took 1.8 seconds.
- Firefox's anti-fingerprinting settings did not alter the result.
- SVG icons without a width and height come out squashed unless a size is set first. 24 of the 106 sites use SVG.

## Migration path

1. **Merge rule**, in `develop` since PR 17: `isEdited()` ignores `picture`. Before that, a bookmark deleted on one device came back if another device had converted its icon.
2. **All icons are converted in `saveManifest()`**, new and existing ones alike. Every save goes through it, so the popup, "save all tabs" and "Refresh" need no code of their own.
3. **Each save converts the 200 largest icons** (about 0.3 s), or as many as it takes to get a vault that is over the limit to fit. `updated_at` stays unchanged. After a conflict, the merge uses the original icons and the result is shrunk again, so a conversion never wins over a real edit.
4. **Nothing to do on the server.** No database migration and no API release.

**Mixed versions.** A device on an older version keeps adding full-size icons, and can put one back when it edits a bookmark. The next save from an updated device shrinks it again. No bookmark data is lost.

Version 0.9.2 (`origin/main`) does not use `picture` in its list at all: it asks Google's favicon service for the icon of every bookmarked hostname. `develop` no longer does this, which is a reason of its own to update every device.

**Going back.** An older version can read the converted vault, but the original icons are gone. To get one back, the bookmark has to be deleted and saved again from its page.

## Checked in Firefox

The built extension ran in Firefox 162 against a local API with a test vault of 1,481 bookmarks, 5.5 MB in total.

- Pinning one bookmark saved the vault again, at 3.3 MB, in 1.7 seconds. Four more saves brought it to 1.9 MB.
- "Save all tabs" saved 19 test pages, including the one with the 7.8 MB icon.

## Limits of this study

- The 106 sites are well-known ones that I chose, not the user's bookmarks. Real vaults may differ.
- Not tested: Firefox with a visible window, Firefox on other systems, and Chrome.
- Icons stored as `http(s)` URLs by "Refresh" are still loaded from the site each time they are shown. Shrinking does not change that. _Fixed on 2027-01-02, see below._

## Chrome, and addresses instead of images (2027-01-02)

In Chrome, `tab.favIconUrl` is the icon's address, not the image. It was stored as it was, so opening the library loaded every such icon from its site. Now:

- An address in `picture` is never loaded. Older bookmarks keep it in the vault, where it does nothing.
- When saving from Chrome, the image comes from `_favicon/`, Chrome's own store of icons, which makes no request. Chrome's globe for unknown pages is not stored.
- Chrome also shows the icon from there for bookmarks without a stored image. Firefox has nothing like it and shows the app's globe.
- "Refresh" downloads the icon and stores the image, up to 1 MB before shrinking.
- The content security policy of the extension's pages only allows images from the extension itself.
