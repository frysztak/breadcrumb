# Breadcrumb

Recipe capture and cooking, for a small group of people sharing one kitchen
instance. Capture from a URL, photos or pasted text; the import pipeline
transcribes, structures and reviews it into the shared library.

Design and technical decisions live in [`specs/`](specs/):

- [`specs/DESIGN.md`](specs/DESIGN.md) — product decisions
- [`specs/TECH_DESIGN.md`](specs/TECH_DESIGN.md) — architecture (T-numbers)
- [`specs/UI_DESIGN.md`](specs/UI_DESIGN.md) — screen flows

Task tracking is in Beads (`bd`) — see `AGENTS.md` and run `bd prime`.

## PWA: install, share target, offline

The web app is an installable PWA (vite-plugin-pwa, `web/src/sw.ts`). The
manifest declares an **OS share target** (`share_target.action = "/share"`):
once installed, Breadcrumb appears in the system share sheet and can receive
links, text and photos from any app.

### Installing

- **Android / desktop Chrome, Edge**: Settings → "Install & share" → *Install
  Breadcrumb* — or the browser menu (⋮ → *Install app* / *Add to Home
  screen*).
- **Desktop Safari/Firefox**: no install button; the share target is
  Chromium-and-Android-only in practice (see below). Use the app in the
  browser or the browser extension.
- **iOS Safari**: *Share → Add to Home Screen* installs a home-screen icon,
  but it is **not** an installable PWA and the share target does **not**
  work (see below).

### The share flow

Share a link from the browser or photos from the gallery → Breadcrumb
receives `POST /share` (multipart) → an import job is created and you land on
the acknowledgement screen ("Saving your recipe") with a link to the inbox.
Up to 4 photos per share; the translate-at-import default applies.

⚠ **iOS limitation — a platform hole, not a workaround.** iOS Safari does
**not implement Web Share Target**; Breadcrumb cannot appear in the iOS
share sheet. On iOS the capture path is *open the app → add recipe → photo*,
or the browser extension. This is documented here and in the app's Settings
screen so it is not rediscovered in testing.

### Offline

The service worker precaches the **app shell** (code, fonts, icons): a cold
launch without a connection renders the shell and shows an offline notice.
**Recipe data is not offline-cached in Phase 1** — reads need connectivity.

### Updates

Registration is prompt-mode: a new deploy shows an update toast ("New
version available") and reloads when you click — it never silently swaps the
app mid-cook.

## Development

```bash
just build   # api + web typecheck/build
just test    # backend (testcontainers Postgres) + frontend suites
```
