# syntax=docker/dockerfile:1

# Multi-arch static FFmpeg/ffprobe binaries. The manifest digest pins both the
# amd64 and arm64 variants while BuildKit selects the target architecture.
FROM mwader/static-ffmpeg:9.1@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 AS static_ffmpeg

# --- build ------------------------------------------------------------------
# Bundle each entrypoint into a self-contained executable with `bun build
# --compile` (bun's single-executable mode). The binaries embed the Bun
# runtime, so the runtime stage needs no node_modules and no build step.
FROM oven/bun:1.4.5 AS build
WORKDIR /app

# Social-video extraction changes frequently, so ship a known yt-dlp
# standalone release rather than Debian's often-stale package or
# ytdlp-nodejs's unpinned postinstall downloader. Checksums are from the
# release's SHA2-256SUMS file.
ARG TARGETARCH=amd64
ARG YT_DLP_VERSION=2026.08.19
RUN DEBIAN_FRONTEND=noninteractive apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /out \
  && case "$TARGETARCH" in \
       amd64) asset=yt-dlp_linux; checksum=58162f9bfdc27458ea47bfcb311cf47028f17d8154a8bf7d689861d46399230a ;; \
       arm64) asset=yt-dlp_linux_aarch64; checksum=b16e4dab368a816cd05d477d698a605a6ae87ccee1c8ffd38fa21d7254141fcc ;; \
       *) echo "unsupported yt-dlp architecture: $TARGETARCH" >&2; exit 1 ;; \
     esac \
  && curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/${asset}" -o /out/yt-dlp \
  && echo "${checksum}  /out/yt-dlp" | sha256sum -c - \
  && chmod 0755 /out/yt-dlp

# Workspace manifests: bun install fails if a declared workspace dir is
# missing. The web source is copied below for the production build; extension
# remains manifest-only because it is not part of this image.
COPY package.json bun.lock tsconfig.base.json ./
COPY api/package.json ./api/
COPY web/package.json ./web/
COPY extension/package.json ./extension/
RUN bun install --frozen-lockfile

COPY api/ ./api/
# Build the Vite frontend so the production API can serve the complete app
# from one origin instead of falling back to API-only mode. Invoke Vite
# directly because the package build script also runs tsc; this image needs
# the deployable static artifact here.
COPY web/ ./web/
RUN cd web && bun run vite build
COPY scripts/prepare-sharp-standalone.mjs ./scripts/prepare-sharp-standalone.mjs
# HEIC is a common iPhone capture format, but sharp's bundled libvips has no
# HEVC decoder. Verify that limitation against a real fixture: upload.ts
# rejects image/heic clearly, and a future sharp build with support must force
# an intentional policy change instead of silently retaining that rejection.
RUN cd api && bun -e "import { access } from 'node:fs/promises'; import sharp from 'sharp'; const fixture = './tests/fixtures/images/thumbnail.heic'; await access(fixture); try { await sharp(fixture).webp().toBuffer(); } catch (err) { const message = err instanceof Error ? err.message : String(err); if (!message.includes('Support for this compression format has not been built in')) throw err; console.log('HEIC decode unavailable; image/heic uploads are rejected'); process.exit(0); } throw new Error('HEIC decode is now available; update the image/heic upload policy')"
# Sharp's native addon and libvips are optional, dynamically resolved files.
# Prepare direct asset imports and patch the ephemeral Sharp install before
# compiling; see https://github.com/lovell/sharp/issues/4283 for why the
# normal compile misses them.
RUN NODE_ENV=production bun scripts/prepare-sharp-standalone.mjs
RUN NODE_ENV=production bun build --compile --minify --sourcemap --bytecode --format=esm ./api/src/main.ts --outfile /out/breadcrumb-api

# --- runtime ----------------------------------------------------------------
# `bun build --compile` embeds the Bun runtime in the binaries, so the runtime
# image only needs a glibc matching the build stage (oven/bun:1.4.5 is Debian
# 13 / glibc 2.41) — plain debian:trixie-slim, no bun, no node_modules.
FROM debian:trixie-slim
ENV NODE_ENV=production
# main.ts serves the copied Vite build from this absolute path in production.
ENV WEB_DIST=/usr/local/share/breadcrumb/web
# ffmpeg/ffprobe extract a bounded transcription MP3 and inspect duration.
# Copy only the static binaries from mwader/static-ffmpeg; the source image is
# GPL-enabled, so retain its license information in the project documentation.
RUN DEBIAN_FRONTEND=noninteractive apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home app \
  && mkdir -p /var/lib/breadcrumb/blobs \
  && chown -R app:app /var/lib/breadcrumb
# Uploaded photos, page images and thumbnails (BLOB_BACKEND=fs, the default).
# The config default ./data/blobs resolves against the cwd (/), which the
# unprivileged app user cannot create, so pin an app-owned absolute path.
# VOLUME keeps blobs out of the container layer: they must survive image
# updates, or every blobs row would point at a missing file. A fresh named
# volume mounted here inherits the app ownership; a bind mount must be
# writable by the app user's uid (`docker run --rm IMAGE id -u`).
ENV BLOB_FS_ROOT=/var/lib/breadcrumb/blobs
VOLUME /var/lib/breadcrumb/blobs
COPY --from=static_ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=static_ffmpeg /ffprobe /usr/local/bin/ffprobe
COPY --from=build /out/breadcrumb-api /usr/local/bin/breadcrumb-api
COPY --from=build /out/yt-dlp /usr/local/bin/yt-dlp
COPY --from=build /app/web/dist /usr/local/share/breadcrumb/web
# SQL migrations for boot-time migration: the compiled binary has no
# module-relative path, so main.ts reads them via MIGRATIONS_DIR.
COPY --from=build /app/api/src/db/migrations /usr/local/share/breadcrumb/migrations
USER app
CMD ["breadcrumb-api"]
