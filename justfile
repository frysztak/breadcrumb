# Dev orchestration lives in the ROOT package.json workspace scripts
# (bun run dev — Foreman-style prefixed output). This file keeps the
# one-shot ops recipes that need env-file handling and shell.

build:
    bun --elide-lines=0 --filter '*' build

build-extension:
    cd extension && npx --no-install vite build && node scripts/package-extension.mjs

build-extension-firefox:
    cd extension && EXTENSION_BROWSER=firefox npx --no-install vite build && EXTENSION_BROWSER=firefox node scripts/package-extension.mjs

test:
    # Backend + frontend suites (breadcrumb-raz.27).
    # Backend tests use testcontainers Postgres — Docker MUST be running
    # (image: tensorchord/vchord-postgres:pg18-v1.1.1, same tag as compose).
    # Tests replay recorded AI fixtures offline; RECORD=1 + LLM env vars
    # regenerates them against a live provider.
    bun --elide-lines=0 --filter '*' test

lint:
    bun --elide-lines=0 --filter '*' lint

db-generate:
    bun --elide-lines=0 --filter ./api db:generate

db-migrate:
    # --env-file: bun --filter sets cwd to api/, where bun's auto .env
    # discovery would miss the repo-root .env. justfile_directory() makes
    # the path absolute so it works no matter where just was invoked.
    bun --elide-lines=0 --env-file="{{justfile_directory()}}/.env" --filter ./api db:migrate

db-seed:
    # Same --env-file note as db-migrate. Idempotent (upsert on code).
    bun --elide-lines=0 --env-file="{{justfile_directory()}}/.env" --filter ./api db:seed

enqueue-noop:
    # Smoke test (breadcrumb-raz.12): enqueues a noop job for a running
    # `just dev-worker` to pick up.
    bun --elide-lines=0 --env-file="{{justfile_directory()}}/.env" --filter ./api enqueue-noop

thumbs-backfill:
    # Queue thumbnail generation for existing blobs whose thumb_key is NULL.
    bun --elide-lines=0 --env-file="{{justfile_directory()}}/.env" --filter ./api thumbs-backfill

create-admin EMAIL PASSWORD:
    # Operator recipe (breadcrumb-raz.10): create an admin account by hand.
    # Errors (existing email, weak password) exit non-zero.
    bun --elide-lines=0 --env-file="{{justfile_directory()}}/.env" --filter ./api create-admin {{EMAIL}} {{PASSWORD}}

test-docker-clean:
    # Remove leftover testcontainers containers (exited postgres from runs
    # that died before Ryuk could reap them). Safe: only touches containers
    # labeled org.testcontainers=true — never the compose stack. No-op when
    # nothing is left (docker rm with zero args would error).
    test -z "$(docker ps -aq --filter label=org.testcontainers=true)" && echo "no testcontainers to clean" || docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)
