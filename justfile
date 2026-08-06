[parallel]
dev: dev-api dev-worker dev-web

dev-api:
    bun --filter ./api dev

dev-worker:
    bun --filter ./api dev:worker

dev-web:
    bun --filter ./web dev

build:
    bun --filter '*' build

test:
    bun --filter '*' test

lint:
    bun --filter '*' lint

db-generate:
    bun --filter ./api db:generate

db-migrate:
    # --env-file: bun --filter sets cwd to api/, where bun's auto .env
    # discovery would miss the repo-root .env.
    bun --env-file=.env --filter ./api db:migrate

db-seed:
    # Same --env-file note as db-migrate. Idempotent (upsert on code).
    bun --env-file=.env --filter ./api db:seed

enqueue-noop:
    # Smoke test (breadcrumb-raz.12): enqueues a noop job for a running
    # `just dev-worker` to pick up.
    bun --env-file=.env --filter ./api enqueue-noop
