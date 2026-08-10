[parallel]
dev: dev-api dev-worker dev-web

dev-api:
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api dev

dev-worker:
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api dev:worker

dev-web:
    bun --filter ./web dev

build:
    bun --filter '*' build

test:
    # Backend + frontend suites (breadcrumb-raz.27).
    # Backend tests use testcontainers Postgres — Docker MUST be running
    # (image: tensorchord/vchord-postgres:pg18-v1.1.1, same tag as compose).
    # Tests replay recorded AI fixtures offline; RECORD=1 + LLM env vars
    # regenerates them against a live provider.
    bun --filter '*' test

lint:
    bun --filter '*' lint

db-generate:
    bun --filter ./api db:generate

db-migrate:
    # --env-file: bun --filter sets cwd to api/, where bun's auto .env
    # discovery would miss the repo-root .env. justfile_directory() makes
    # the path absolute so it works no matter where just was invoked.
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api db:migrate

db-seed:
    # Same --env-file note as db-migrate. Idempotent (upsert on code).
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api db:seed

enqueue-noop:
    # Smoke test (breadcrumb-raz.12): enqueues a noop job for a running
    # `just dev-worker` to pick up.
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api enqueue-noop

create-admin EMAIL PASSWORD:
    # Operator recipe (breadcrumb-raz.10): create an admin account by hand.
    # Errors (existing email, weak password) exit non-zero.
    bun --env-file="{{justfile_directory()}}/.env" --filter ./api create-admin {{EMAIL}} {{PASSWORD}}

test-docker-clean:
    # Remove leftover testcontainers containers (exited postgres from runs
    # that died before Ryuk could reap them). Safe: only touches containers
    # labeled org.testcontainers=true — never the compose stack. No-op when
    # nothing is left (docker rm with zero args would error).
    test -z "$(docker ps -aq --filter label=org.testcontainers=true)" && echo "no testcontainers to clean" || docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)
