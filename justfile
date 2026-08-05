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
    bun --filter ./api drizzle-kit migrate
