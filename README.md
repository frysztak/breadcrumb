# Breadcrumb

Recipe capture and cooking, for a small group of people sharing one kitchen
instance. Capture from a URL, Instagram video, photos or pasted text; the
import pipeline transcribes, structures and reviews it into the shared library.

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

## Instagram video import

Instagram Reel/post URLs use `yt-dlp` to retain the original MP4 and poster,
`ffmpeg` to extract bounded audio, and an OpenAI-compatible speech-to-text
endpoint. The caption and transcript are labelled separately and then join the
normal recipe pipeline at its structure step.

Configure:

```dotenv
TRANSCRIPTION_BASE_URL=https://api.openai.com/v1 # defaults to BREADCRUMB_LLM_BASE_URL
TRANSCRIPTION_API_KEY=...                        # defaults to the main LLM key on the same endpoint
MODEL_TRANSCRIPTION=whisper-1
# Optional for login-gated/rate-limited posts:
INSTAGRAM_COOKIES_FILE=/run/secrets/instagram-cookies.txt
```

Public posts are attempted without authentication when no cookie file is set.
For authenticated access, use a **dedicated browser profile containing only a
dedicated Instagram account**, export a Netscape-format jar on that machine,
then mount it read-only. `--cookies-from-browser` may export every cookie in the
selected profile, not only Instagram's; do not point it at your everyday
profile.

```bash
yt-dlp --cookies-from-browser 'chrome:PROFILE' \
  --cookies instagram-cookies.txt \
  --skip-download 'https://www.instagram.com/reel/SHORTCODE/'
chmod 600 instagram-cookies.txt
```

```yaml
services:
  api:
    environment:
      INSTAGRAM_COOKIES_FILE: /run/secrets/instagram-cookies.txt
    volumes:
      - ./secrets/instagram-cookies.txt:/run/secrets/instagram-cookies.txt:ro
```

Treat that file like a password and replace it when Instagram invalidates the
session. The worker copies it per job because `yt-dlp --cookies` rewrites its
cookie jar; the mounted secret itself remains read-only. The Docker image ships
a checksum-pinned `yt-dlp` plus
`mwader/static-ffmpeg:9.0.1@sha256:54e55b0cb8f672870fc38ceb2e6c411855cb3b39c505f5f3b2505ee01ed5f2b7`,
pinned by its multi-arch manifest digest; local development needs `yt-dlp`,
`ffmpeg`, and
`ffprobe` on `PATH` (or `YT_DLP_PATH`, `FFMPEG_PATH`, and `FFPROBE_PATH`). The
static-ffmpeg build enables GPL codecs; redistribution must follow FFmpeg's
[licensing terms](https://ffmpeg.org/legal.html) and the upstream
[static-ffmpeg license/build documentation](https://github.com/wader/static-ffmpeg).
The compiled API image also embeds Sharp's architecture-specific native addon
and libvips library, then extracts them to a private temporary directory at
startup because Bun's single-file build does not resolve Sharp's dynamic
optional assets automatically ([sharp#4283](https://github.com/lovell/sharp/issues/4283)).

Audio transcription alone cannot recover text or quantities shown only on
screen. Such omissions stay visible for correction on the review screen rather
than being invented by the recipe model.

## Development

```bash
just build   # api + web typecheck/build
just test    # backend (testcontainers Postgres) + frontend suites
```
