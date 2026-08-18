# syntax=docker/dockerfile:1

# --- build ------------------------------------------------------------------
# Bundle each entrypoint into a self-contained executable with `bun build
# --compile` (bun's single-executable mode). The binaries embed the Bun
# runtime, so the runtime stage needs no node_modules and no build step.
FROM oven/bun:1.3.14 AS build
WORKDIR /app

# Workspace manifests: bun install fails if a declared workspace dir is
# missing, so ship the web/extension stubs even though only api/ is built.
COPY package.json bun.lock ./
COPY api/package.json ./api/
COPY web/package.json ./web/
COPY extension/package.json ./extension/
RUN bun install --frozen-lockfile

COPY api/ ./api/
# HEIC is a common iPhone capture format, but sharp's bundled libvips has no
# HEVC decoder. Verify that limitation against a real fixture: upload.ts
# rejects image/heic clearly, and a future sharp build with support must force
# an intentional policy change instead of silently retaining that rejection.
RUN cd api && bun -e "import { access } from 'node:fs/promises'; import sharp from 'sharp'; const fixture = './tests/fixtures/images/thumbnail.heic'; await access(fixture); try { await sharp(fixture).webp().toBuffer(); } catch (err) { const message = err instanceof Error ? err.message : String(err); if (!message.includes('Support for this compression format has not been built in')) throw err; console.log('HEIC decode unavailable; image/heic uploads are rejected'); process.exit(0); } throw new Error('HEIC decode is now available; update the image/heic upload policy')"
RUN bun build --compile ./api/src/main.ts --outfile /out/breadcrumb-api \
 && bun build --compile ./api/src/worker.ts --outfile /out/breadcrumb-worker

# --- runtime ----------------------------------------------------------------
# `bun build --compile` embeds the Bun runtime in the binaries, so the runtime
# image only needs a glibc matching the build stage (oven/bun:1.3.14 is Debian
# 13 / glibc 2.41) — plain debian:trixie-slim, no bun, no node_modules.
FROM debian:trixie-slim
RUN useradd --create-home app
COPY --from=build /out/breadcrumb-api /usr/local/bin/breadcrumb-api
COPY --from=build /out/breadcrumb-worker /usr/local/bin/breadcrumb-worker
# SQL migrations for boot-time migration: the compiled binary has no
# module-relative path, so main.ts reads them via MIGRATIONS_DIR.
COPY --from=build /app/api/src/db/migrations /usr/local/share/breadcrumb/migrations
USER app
CMD ["breadcrumb-api"]
