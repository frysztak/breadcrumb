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
    bun --filter ./api drizzle-kit generate

db-migrate:
    # --env-file: bun --filter sets cwd to api/, where bun's auto .env
    # discovery would miss the repo-root .env.
    bun --env-file=.env --filter ./api db:migrate

db-seed:
    # Same --env-file note as db-migrate. Idempotent (upsert on code).
    bun --env-file=.env --filter ./api db:seed
