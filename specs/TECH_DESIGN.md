# Breadcrumb — Technical Architecture

> Status: technical design. Companion to `DESIGN.md` (product), `UI_DESIGN.md`
> (surfaces). `§n` point at those docs unless prefixed `T` (this one). This doc
> answer: *what we build with, how pieces fit, which product decisions constrain
> stack*.

---

## T1. Constraints driving every choice

From `DESIGN.md`, rough order of how much they narrow field:

1. **Self-hosted, FOSS, multi-user.** Deploy = one `docker compose up` for
   household admin. No managed-cloud-only parts, no per-seat SaaS in critical
   path.
2. **AI is product, not feature.** Extraction, OCR/vision, tag suggestion,
   food-name generation, embeddings, semantic search, later planner generation.
   Stack must make LLM work ordinary, not heroic.
3. **Everything expensive async.** Capture pipeline = background queue, per-task
   status, retry, user-visible inbox (§10).
4. **Structured ingredient lines are crux** (`DESIGN.md` closing note). Import,
   nutrition, scaling, dedup, ingredient search all degrade together if layer weak.
5. **Multilingual by design.** Polish and English recipes side by side (no
   cross-language search — §7, distinct canonical keys; translate-at-import
   is the lever). Corpus is mixed-language, so FTS must stay tokeniser-agnostic.
6. **Blob storage day one.** Source images and videos stored as-is (§3).
7. **Frontend mirror `pennywise`.** React 19 / Vite / TS / shadcn, feature-folder
   architecture, generated typed API client, TanStack Router + Query.

---

## T2. Stack summary

| Layer | Choice |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind v4, shadcn/ui, TanStack Router + Query |
| API | Python 3.13, FastAPI, Pydantic v2 |
| Contract | OpenAPI 3.1 generated from FastAPI → TS client + TanStack Query hooks |
| Persistence | PostgreSQL 17 + `pgvector`, `pg_trgm`, `unaccent` |
| ORM / migrations | SQLAlchemy 2.0 (async) + Alembic |
| Background jobs | Postgres-backed queue (Procrastinate), own job state machine on top |
| Blob storage | Content-addressed store; local filesystem default, S3-compatible optional |
| LLM access | OpenAI-compatible gateway, provider configurable per instance |
| Embeddings | Local multilingual model (BGE-M3 / multilingual-e5) via sentence-transformers |
| Auth | Opaque DB session tokens, HTTP-only cookies, Argon2id |
| Packaging | Docker Compose: `api`, `worker`, `postgres` (+ optional `minio`) |

---

## T3. Backend language decision

### Decision: Python 3.13 + FastAPI

Two criteria given — *AI capability*, *hireability*. Python win both. Not close
on first.

**AI capability.** Work items in `DESIGN.md` map to Python libraries with no
equivalent elsewhere:

| Pipeline step | Python library | Alternative in Node/Go/JVM |
|---|---|---|
| Recipe scraping from blogs | `recipe-scrapers` — 500+ site-specific extractors, JSON-LD `schema.org/Recipe` handling | Nothing comparable; you write scrapers yourself |
| Reader-view extraction (§3) | `trafilatura` | `@mozilla/readability` — decent, less accurate |
| Ingredient line parsing (§4 crux) | `ingredient-parser-nlp` (CRF model — English only), `pint` for units | Hand-rolled + LLM only |
| Unit/quantity normalisation | `pint` (mature dimensional analysis) | Ad-hoc |
| Embeddings, locally | `sentence-transformers` — any HF model on CPU | Must call a paid API or run a sidecar |
| Speech-to-text (§3, later) | `faster-whisper` in-process | Sidecar service |
| Structured LLM output | Pydantic schema → JSON Schema, `instructor` / native structured outputs | Zod equivalents exist, fine |
| Image derivatives | `Pillow` | `sharp` (Node is actually better here) |

Half of these = pipeline steps we would otherwise build ourselves. That is whole
argument: with Python, crux layer (T1.4) starts from working deterministic
baseline that LLM only corrects, not replaces.

One caveat: `ingredient-parser-nlp` is an English CRF, so the deterministic
baseline exists for English text only. For Polish the baseline is the LLM parse
plus deterministic *validation* (closed unit table) — the crux-layer argument
weakens there but does not invert; the other libraries still earn their place.

**Hireability.** Python top-2 in backend postings generally, default in
essentially every "LLM/RAG engineer", "AI platform", "ML infra" role.
`FastAPI + Pydantic + Postgres + pgvector + Celery-style workers` close to modal
job description for AI-adjacent backend work in 2026. Go backend (pennywise)
reads infra/platform; Python one reads product+AI.

### Alternatives, and why not

- **TypeScript / NestJS.** Real advantage: one language, shared types with
  frontend, no context switch. Real cost: AI ecosystem lags 6–18 months, recipe
  libraries above do not exist. You spend project's highest-risk budget
  (ingredient parsing) reimplementing solved problems. Hireability comparable to
  Python, less AI signal.
- **Go.** What pennywise uses, buys single-binary self-hosted distribution — real
  loss when we move away (T12). But Go AI story thin, pipeline here is
  text-munging heavy, Go bad at that ergonomically. Also: second Go app teaches
  nothing new.
- **Kotlin/Spring.** Most hireable in enterprise, least in AI. Wrong bet for
  project whose whole differentiator is AI.

### Honest costs of choosing Python

- **Distribution gets worse.** No `curl the binary` self-host story; Docker
  mandatory. For FOSS self-hosted app that is real adoption tax. Mitigation: one
  well-built image running both `api` and `worker` entrypoints, plus first-class
  `docker-compose.yml`.
- **Runtime cost.** Irrelevant — workload IO-bound, expensive parts are LLM
  calls, not web layer.
- **Discipline required.** Async SQLAlchemy plus sync ML library
  (sentence-transformers) in same process = footgun. Rule: **embeddings and any
  CPU-bound model work run only in worker**, never in API process.

---

## T4. Data store

### Decision: PostgreSQL 17, single store

One database serves relational data, full-text search, vector search, job queue.
No separate vector DB, no Elasticsearch, no Redis (initially).

Extensions: `pgvector` (semantic search), `pg_trgm` (fuzzy food/tag matching,
title filter), `unaccent` (diacritic-insensitive Polish search), `citext`
(emails, tag normalisation).

**Why not SQLite** (pennywise uses it, friendlier to self-hosters): multiple
worker processes writing concurrently, vector indexing (`sqlite-vec` works but
young), multilingual FTS. Queue alone — needs `SELECT … FOR UPDATE SKIP LOCKED`
under concurrency — argues Postgres. Accepted cost: self-hosters run two
containers instead of zero.

### Core schema sketch

Instance-wide (shared, per `DESIGN.md` §10):

```
users(id, email citext unique, password_hash, display_name, ui_language,
      unit_pref 'metric'|'imperial', role, disabled_at, created_at)
sessions(token_hash pk, user_id, created_at, expires_at, last_seen_at)

recipes(id, title, language, servings, notes, state 'draft'|'reviewed',
        author_user_id, imported_by_user_id, main_image_id,
        archived_at, version int, created_at, updated_at,
        search_tsv tsvector generated, embedding vector(1024))
ingredient_lines(id, recipe_id, position,
                 quantity_min numeric, quantity_max numeric,  -- max NULL = single value;
                                                              -- both NULL = "to taste"
                 quantity_raw text, unit, food_id nullable, prep_note,
                 raw_text, match_state)
steps(id, recipe_id, position, text)
recipe_images(id, recipe_id, blob_id, position)
tags(id, name citext unique, normalised_name)
recipe_tags(recipe_id, tag_id)

foods(id, canonical_key citext unique,       -- match key in the food's own language (§6)
      language,                               -- the food's own language; scopes matching (T8)
      display_name,                           -- dictionary form, own language — only name
      scaling_class 'bulk'|'seasoning',
      data_state 'complete'|'partial'|'missing',
      embedding vector(1024), created_at)
food_aliases(food_id, name citext, source 'llm'|'user'|'merge')
                                               -- many per food, own language; match target
                                               -- only, never rendered (T8 step 2, merge)
food_nutrition(food_id, source, per_100, kcal, fat, saturates, carbs,
               sugars, fibre, protein, salt, fetched_at)
food_measures(food_id, kind 'package'|'piece', label, grams, source)

sources(id, recipe_id, kind 'web'|'image'|'video', url, blob_id,
        reader_text, content_sha256, captured_at)
comments(id, recipe_id, user_id, body, private bool, created_at)
```

Per-user:

```
collections(id, owner_user_id, name, kind 'manual'|'smart', rule jsonb)
collection_recipes(collection_id, recipe_id, position)
cook_log(id, user_id, recipe_id, cooked_on)
nutrition_profiles(user_id, diet, allergies jsonb, targets jsonb)
notifications(id, user_id, kind, payload jsonb, read_at, created_at)
```

Pipeline:

```
import_jobs(id, created_by_user_id, input_kind, input_ref, blob_id,
            status 'queued'|'running'|'needs_review'|'failed'|'done',
            step, attempts, last_error, recipe_id nullable,
            created_at, updated_at)
blobs(id, sha256 unique, size, mime, backend_key, thumb_key, created_at)
ai_usage(id, user_id, job_id, task, model, prompt_tokens,
         completion_tokens, cost_micros, created_at)
```

Notes:

- **`blobs` content-addressed by `sha256`.** Re-sharing same photo dedupes
  storage free, gives dedup detection (§5) its exact-match signal, no extra work.
- **`recipes.version`** bumped every write. Editor sends version it loaded;
  mismatch still saves (last-write-wins decided, §11) but returns `stale: true`
  so UI can show "this changed while you were editing" — closes `UI_DESIGN.md`
  open Q7 for near-zero cost.
- **`language` on recipes and foods**, set at creation. Translate toggle on →
  target language; off → LLM-detected at structure (ISO 639-1, free and
  accurate at recipe length). NULL legal on recipes (manual entry); matching
  then falls back to unscoped with LLM disambiguation as backstop (T8). Foods
  always have a language — LLM mints key, name and language in one call.
- **`match_state` on ingredient lines** = what review screen's missing-data
  summary reads (`UI_DESIGN.md` §5.1). Unmatched and unquantified rows legal,
  must persist.

---

## T5. API contract and codegen

Pennywise uses protobuf + Connect RPC with generated Connect-Query hooks. Python
Connect implementations immature, so we get same developer experience other way:

1. FastAPI routes typed with Pydantic v2 models → OpenAPI 3.1 emitted
   automatically.
2. `@hey-api/openapi-ts` with TanStack Query plugin generates `web/src/gen/` —
   typed client + query/mutation hooks, same shape as pennywise's
   `web/src/gen/api`.
3. `just gen` runs schema export + client generation; generated code committed,
   never hand-edited.

Keeps pennywise workflow (**edit contract → regenerate → red squiggles show
every call site that must change**) without protobuf toolchain.

Conventions:

- REST-ish resource routes under `/api/v1/`, cookie session auth.
- Validation is Pydantic; single exception handler maps domain errors to
  RFC 9457 problem+json.
- Long operations never block: capture endpoints return `202` with `import_job`
  id.
- Media served from `/api/v1/blobs/{id}` and `/thumb`, authorised, with
  `Cache-Control: immutable` (safe — content-addressed).

Food routes, called out because they serve two different surfaces — the
ingredient row's picker (`UI_DESIGN.md` §5.2, latency-sensitive, keystroke rate)
and the food database screen (§9.3, browse and repair):

```
GET    /api/v1/foods                 ?q= &state= &unused= , cursor-paginated
GET    /api/v1/foods/search          picker autocomplete: trigram + vector,
                                     ranked, small limit, no facets
POST   /api/v1/foods                 inline create from picker (see T8)
GET    /api/v1/foods/{id}
PATCH  /api/v1/foods/{id}            display name now; nutrition/measures Phase 3
POST   /api/v1/foods/{id}/merge      body {into_food_id}, admin-only
GET    /api/v1/foods/{id}/usage      recipes referencing this food
```

Tag routes (Phase 2, tag editor):

```
GET    /api/v1/tags                  ?q= , cursor-paginated, with usage_count
PATCH  /api/v1/tags/{id}             rename; 409 if target name exists
DELETE /api/v1/tags/{id}             admin-only; cascade removes from all recipes
```

`/search` deliberately separate from the list endpoint: the picker wants ranked
top-10 with fuzzy and vector recall, the database screen wants stable filtered
pagination. One endpoint serving both ends up bad at each.

**Live updates.** Import inbox and notification badge must move without polling.
Phase 1: SSE endpoint `/api/v1/events` per user, pushing job status transitions
and notifications; TanStack Query invalidates affected keys on receipt. SSE, not
WebSockets — one-directional, survives proxies, trivial in FastAPI.

---

## T6. Background pipeline

### Queue

**Decision: Procrastinate** — Postgres-backed, asyncio-native task queue.

Rationale: no Redis to operate (matters for self-hosting), and — real argument —
**transactional enqueue**: `import_jobs` row and its first task commit in same
transaction, so job can never exist without work scheduled or vice versa. With
Redis-backed queues that gap is real source of stuck imports.

Trade-off plain: **Celery + Redis is more common CV line.** Queue library sits
behind our own `jobs/` interface, so switching later is day's work. If
hireability signal matters more than ops simplicity, swap it — nothing else in
design depends on choice.

### Job state is ours, not the queue's

Queue library owns "run this function, retry on failure". Does **not** own
product state. `import_jobs` = source of truth for import inbox
(`UI_DESIGN.md` §3), with explicit `status` + `step` UI renders directly. Reading
queue library's internal tables to drive product surface is how that surface
becomes unfixable.

Steps are **separate tasks chained by job row**, not one long function, so
failure at "food matching" retries only that step and inbox can say which step
failed in plain language.

### Capture pipeline

```
ingest → fetch/extract → structure → translate (optional) → parse ingredients
       → match foods → suggest tags → embed → dedupe check → needs_review
```

| Step | Implementation |
|---|---|
| **ingest** | Store input; images/videos hashed and written to blob store; create `import_jobs` row; return immediately (§3, decided) |
| **fetch (web)** | `recipe-scrapers` first — if the site has JSON-LD `Recipe`, extraction is deterministic, free and near-perfect. Fall back to `trafilatura` reader text → LLM. Reader text saved as the source (§3) |
| **fetch (image)** | **Skip OCR: send the image to a vision model directly.** For a photographed handwritten card, a VLM outperforms Tesseract→LLM by a wide margin, and it is one step instead of two. `pytesseract` kept only as an offline fallback for instances with no vision model configured |
| **structure** | LLM with a strict JSON Schema derived from the `RecipeDraft` Pydantic model — response includes ISO 639-1 `language` (LLM language ID is free and accurate at recipe length), stored on the recipe; validation failure → one repair retry → step fails with a readable reason |
| **translate (optional)** | Only when the capture's translate toggle is on (§3, default on). LLM translates title, steps, notes, and the now-structured ingredient line raw text into the instance primary language. Downstream steps (parse, match, tags) run over the translated text. Original prose is not retained. Sets `recipes.language` to the target language |
| **parse ingredients** | Model returns structured lines — multilingual for free, which matters: `ingredient-parser-nlp` is an English-only CRF, so for Polish text the deterministic layer is *validation*, not parsing (units checked and converted against a closed known-unit table — the picker is a closed set, `UI_DESIGN.md` §5.1; culinary units like `szklanka` are config rows, not code). English text gets the CRF cross-check. Unquantified lines ("to taste") persist with `quantity_min/max = NULL` and are excluded from nutrition (§4 open item) |
| **match foods** | See T8. Canonical key is in the recipe's now-current language (post-translate-or-keep) |
| **suggest tags** | LLM prompted **with the instance's existing tag list** in the recipe's now-current language, told to reuse before inventing; results normalised (casefold, trim, accent-fold) against `tags.normalised_name`. Directly attacks the tag-sprawl gap (§5) at its cheapest point |
| **embed** | Local model, worker-side (T7) |
| **dedupe** | Normalised source URL match only (§5), backed by a unique index on normalised URL for web sources. Match → import marked duplicate, **no new recipe, no refresh** of the existing one; user notified with a link to the library copy. No similarity-based dedup, no merge flow |

Failure policy: transient (network, 429, 5xx) → exponential backoff, capped
attempts. Deterministic (schema violation, unsupported input) → fail fast with
user-readable message; inbox offers retry.

### Other job types

- `food_enrichment` — Open Food Facts fetch on the food's own-language
  canonical key (USDA dropped; canonical key no longer assumed English). Energy
  normalised from kJ where kcal absent. Never auto-accepts top hit below
  similarity threshold; marks food `partial` instead.
- `embedding_backfill` — re-embeds after edits and on model change.
- `thumbnail` — derivative generation on upload.

---

## T7. AI layer

### Provider access

Single `app/ai/` module. All calls go through one gateway with **configurable
OpenAI-compatible base URL**, so instance admin can point at Anthropic, OpenAI,
OpenRouter, or local Ollama/vLLM without code changes. Config maps *task* →
*model*, not code → model:

```
BREADCRUMB_LLM_BASE_URL / API_KEY
MODEL_EXTRACTION=…        # mid-tier, structured output, the quality-critical one
MODEL_VISION=…            # image → recipe
MODEL_CHEAP=…             # tag suggestion, food keys + display names, classification
MODEL_EMBEDDING=local:BAAI/bge-m3
```

Requests Pydantic-schema-constrained, validated on return, retried once with
validation error fed back. No free-text parsing of model output anywhere.

### Embeddings — local, and that is the point

**Decision: run embedding model in-process in worker** (BGE-M3 or
`multilingual-e5-large`, 1024-dim, CPU, `sentence-transformers`).

Resolves two open questions in `DESIGN.md` at once:

- **Semantic search cost/refresh (now decided in `DESIGN.md` §11).** Local model
  makes embedding free at margin. Backfilling 5,000 recipes = CPU minutes, not
  bill. Re-embedding on every edit enqueues a queued background task
  (T6 `embedding_backfill`); cheap at scale, no user-facing latency.
- **Cross-language search = not a feature (`DESIGN.md` §7).** Polish `cebula`
  and English `onion` are distinct foods (distinct canonical keys). BGE-M3
  remains multilingual for *same-language* semantic search: Polish query
  "zupa z soczewicy" still retrieves a kept-Polish lentil soup recipe. But
  vector recall is not asked to bridge across the language barrier — that's
  the user's translate-at-import decision.

Cost: ~2 GB RAM in worker, model download at first run. Acceptable for
self-hosted app that already needs database.

### "RAG" — precise scope

Name it honestly: Phase 2 semantic search is **vector retrieval**, not RAG.
Nothing generated from retrieved documents. Actual retrieval-augmented
generation appears exactly once, later: planner Mode A, where library is searched
and, if nothing fits, recipe generated with retrieved recipes as style/context.
Design retrieval service callable by both, then stop — building RAG framework for
search box is classic overbuild here.

### Cost control

Every call writes `ai_usage` row (task, model, tokens, estimated cost). Per-user
daily token budget and per-instance ceiling enforced in gateway; exceeding fails
job with clear inbox message rather than silently queueing forever. (Specific
limits deferred — `DESIGN.md` §11 open Q2, "ignored for now".)

---

## T8. Ingredient → food matching

Highest-risk component (§4, §6). Deterministic first, LLM last:

1. **Normalise** parsed food string: lowercase, `unaccent`, strip prep words.
2. **Exact / alias lookup** against `foods.display_name`,
   `foods.canonical_key` and `food_aliases` — scoped to `foods.language =` the
   recipe's language.
3. **Fuzzy lexical**: `pg_trgm` similarity over display names, canonical keys
   and aliases, same language scope.
4. **Vector**: cosine over `foods.embedding`, same language scope — catches
   `twarożek` → `twaróg`. The scope is a SQL `WHERE`, not a property of the
   model: BGE-M3 is multilingual and unfiltered *will* return cross-language
   neighbours (`onion` ≈ `cebula`, distinct foods; `DESIGN.md` §7). Recipe
   language NULL (undetected) → unscoped fallback; step 5 rejects
   cross-language hits.
5. **LLM disambiguation** only when candidates close: model picks among *existing*
   candidates or answers "new food", given recipe context ("cheese" in pizza
   recipe ≠ "cheese" in cheesecake).
6. **Create lazily** if new: insert `foods` row with LLM-supplied canonical
   key, display name and `language` — all in the recipe's now-current language
   (after §3 translate-or-keep) — then enqueue `food_enrichment`.

Rules that keep this honest:

- Canonical key **in the food's own language**, not English — USDA dropped, OFF
  is multilingual enough for common PL/EU ingredients (§6). Match below
  threshold stores `food_id = NULL` with `match_state =
  'unmatched'` rather than guessing. Silent wrong matches corrupt every macro
  downstream (§6); empty cell recoverable, wrong cell not.
- Coverage ("based on 8/10 ingredients") computed from `match_state` + nutrition
  availability — no confidence scores, per product decision.

### Foods created by hand, not by pipeline

`POST /api/v1/foods` from the picker is the *other* creation path
(`UI_DESIGN.md` §5.2) and does not get to skip the above. User supplies a
display name in their own language; canonical key is LLM-supplied in **that
same language** and drives enrichment. So the endpoint runs steps 1–4 against
the resolved key before inserting, and returns an existing food if one matches.
Otherwise the picker becomes the fastest duplicate generator in the app: user
corrects a bad match by creating `twarożek`, canonicalisation later resolves it
to `twarożek` (canonical) that already exists.

Whether that resolution happens inside the request or in a job is open
(T15.6).

### Merge

`POST /api/v1/foods/{id}/merge` in one transaction: repoint
`ingredient_lines.food_id`, keep target's display name, demote loser's
`canonical_key` and display name to alias rows, delete source. Same-language
pairs only — cross-language merge rejected (`UI_DESIGN.md` §9.3). Retaining
the loser's names as aliases means future matching resolves them instead of
re-creating the food — merging without that just invites it back.

Cheap while a food is a key, names and an embedding. From Phase 3 it must also
reconcile `food_nutrition` and `food_measures`, so **build merge in Foundation**
(T14), not alongside tag merge in Phase 2.

---

## T9. Search

Hybrid, in Postgres, from Phase 2:

- **Lexical**: `tsvector` over title, steps, notes, tags, source text, plus
  matched food canonical keys and display names. No cross-language
  bridging — a Polish recipe with `cebula` is not retrievable by `onion`
  (`DESIGN.md` §7); translate-at-import is the user's lever for a unilingual
  library. Config: `simple` + `unaccent` (language-guessing setup does worse
  on mixed-language corpus than plain unaccented tokens plus trigram).
  Instance may optionally install Polish Hunspell dictionary; query builder
  reads configured config name.
- **Semantic**: `pgvector` HNSW over `recipes.embedding` (halfvec to halve index
  size).
- **Fusion**: Reciprocal Rank Fusion over both result sets. No tuning knobs
  exposed.
- **Facets**: plain SQL over indexed columns and join tables — tags, collections,
  ingredient include/exclude, source kind, imported-by, draft state, cooked
  state, later nutrition ranges. Nutrition facets carry coverage floor so
  low-coverage recipes not silently compared (§6).

Phase 1 needs none of this. `UI_DESIGN.md` §2 recommends client-side title
filter — do that, it is controlled input and `Array.filter`.

**Scale (decided in `DESIGN.md` §11):** library grid uses cursor pagination
(`created_at, id`) **and** `@tanstack/react-virtual` for the visible window —
both, not either/or. Cards load thumbnail derivatives only. Cheap now, painful
later.

---

## T10. Storage, media, auth

**Blob store.** Interface with two implementations: local filesystem (default,
zero-config) and S3-compatible (MinIO/Garage/Backblaze). Objects keyed by
`sha256`; thumbnails generated in worker with Pillow, stored as separate blobs.
Served through API so authorisation applies; content-addressed keys make
aggressive caching safe. Retention/quota deliberately unimplemented (deferred
per `DESIGN.md` §3) — schema records `size` per blob so policy can be added
without migration.

**Export (open Q3).** Worker job writes zip: recipes as JSON + Markdown, plus
source media, plus manifest. Cheap now because blob layer already enumerates
everything; expensive to retrofit later, as product doc says.

**Auth.** Opaque random session token, SHA-256 hashed at rest in `sessions`,
delivered as `HttpOnly; SameSite=Lax; Secure` cookie — same model as pennywise.
Argon2id for passwords. **Registration: admin-creates-users** (`UI_DESIGN.md`
recommendation, adopted — smallest surface, matches "one trusted instance").
OIDC later addition behind same session issuance.

**Browser extension auth** = separate problem: extensions cannot rely on cookies
to arbitrary self-hosted origin. Extension holds **user-issued API token**
(`api_tokens` table, scoped capture-only), entered once in extension options page.

---

## T11. Frontend

Mirrors pennywise deliberately — same libraries, same layout, same conventions.

```
web/src/
  features/          # things that change together live together
    auth/ library/ capture/ import-inbox/ review/ recipe/
    collections/ notifications/ admin/ settings/
  shared/
    components/ui/   # shadcn primitives
    components/ hooks/ lib/
  routes/            # TanStack Router file-based, routeTree.gen.ts generated
  gen/               # generated OpenAPI client + query hooks — never edited
  i18n/
```

Libraries, matching pennywise's `package.json` where sensible: React 19 with
React Compiler, TanStack Router + Query + Table + Virtual, shadcn/ui on Tailwind
v4, `react-hook-form` + `zod`, `zustand` for local UI state, `i18next` (with ICU
plugin, per §7), `sonner`, `next-themes`, `lucide-react`. Storybook, Vitest +
Testing Library, Playwright.

Breadcrumb-specific additions:

- **`vite-plugin-pwa`** — required, not cosmetic: OS share target (§8.2) only
  exists once installed. Manifest declares
  `share_target: { action: "/share", method: "POST", enctype:
  "multipart/form-data" }`; service worker forwards payload to capture endpoint
  and redirects to acknowledgement.
  ⚠ **iOS Safari does not implement Web Share Target.** On iOS, capture is
  "open app → upload photo" or browser extension. Platform hole, not something
  design can route around; state it in docs rather than discovering it in testing.
- **`@tanstack/react-virtual`** for library grid (T9).
- **Ingredient row editor** = one component used by both recipe editor and review
  screen's extraction pane, per `UI_DESIGN.md` §5 — enforced by living in
  `features/recipe/` and being imported by `features/review/`, not copied.

**Browser extension** (`extension/`): MV3, plain TS built with Vite + CRXJS,
sharing `shared/lib` types via generated client. Popup only — title/URL, save
button, result state.

**Dev/prod serving**, same trick as pennywise: in dev, FastAPI proxies unknown
paths to Vite dev server (`localhost:5173`); in prod it serves `web/dist`
statically with SPA fallback. One origin, no CORS, cookies just work.

---

## T12. Repository layout and operations

```
breadcrumb/
  api/
    app/
      main.py  config.py  deps.py
      api/v1/            # routers
      domain/            # services — the actual logic
      models/            # SQLAlchemy
      schemas/           # Pydantic (request/response + LLM output schemas)
      jobs/              # queue tasks + pipeline steps
      ai/                # gateway, prompts, embedding, evals
      search/ storage/ notifications/
    migrations/          # Alembic
    tests/
  web/
  extension/
  docker/
  justfile
  DESIGN.md UI_DESIGN.md TECH_DESIGN.md
```

`just dev` runs `api`, `worker`, `web`, `storybook` in parallel (mirrors
pennywise's justfile). `just gen` exports OpenAPI and regenerates TS client.

**Deployment**: one image, two entrypoints (`api`, `worker`), plus Postgres.
Compose file ships in-repo; MinIO opt-in. Config via environment variables loaded
by `pydantic-settings`.

**Observability**: `structlog` JSON logs with request id + user id (pennywise
parity), OpenTelemetry optional, `ai_usage` as cost ledger.

---

## T13. Testing

- **Backend**: `pytest` + `pytest-asyncio`, real Postgres via `testcontainers`
  (schema-dependent logic — FTS, vector, `SKIP LOCKED` — untestable against mock).
- **LLM calls behind a protocol**, with recorded fixtures for unit tests.
- **Extraction eval set** — the one non-obvious piece of test infrastructure, and
  the one that matters most. Fixed corpus of ~40 saved inputs (blog HTML,
  photographed cards, Polish and English) with hand-checked expected output,
  scored on field-level accuracy: title, servings present, ingredient count,
  quantity/unit correctness, food match rate. Run on demand against real model.
  Without this, prompt and model changes unfalsifiable and quality drifts
  silently — the failure mode that kills AI features (§3: "silent auto-save
  destroys trust").
- **Frontend**: Vitest + Testing Library per feature, Playwright for the one flow
  that must work end to end (`UI_DESIGN.md` §11), Storybook for shared component
  inventory.

---

## T14. Phase → technical work

**Foundation.** Postgres + Alembic, SQLAlchemy models, FastAPI skeleton +
OpenAPI codegen, sessions/auth + admin user management, blob store + thumbnails,
queue + `import_jobs` state machine, SSE events, notification inbox, recipe CRUD,
tags, manual collections, i18n scaffolding, food entity + lazy creation +
enrichment jobs, **food database screen (list, display-name edit, merge —
`UI_DESIGN.md` §9.3)**, React shell with router/query/shadcn.

**Phase 1 — Capture.** `recipe-scrapers` + `trafilatura` web import; VLM image
import; structuring with schema-constrained output; ingredient parsing +
normalisation; tag suggestion; review screen; import inbox; library grid with
virtualisation and client-side title filter; PWA + share target; browser
extension.

**Phase 2 — Organisation.** Embedding model in worker + one-off batched
backfill job (and re-embed-on-edit now enqueued from Foundation queue); hybrid
search + facets; bulk operations; tag editor (rename reject-on-collision,
admin-only delete); **food merge *suggestions*
from `foods.embedding`** (mechanism already there from Foundation); archive;
duplicate-URL notice on import (no re-import); cook log; comments.

**Phase 3 — Nutrition.** OFF fetcher hardened; unit normalisation with
piece/package weights; nutrition computation + coverage; nutrition facets;
serving scaling; shopping list with package snapping.

**Later.** Planner (deterministic macro arithmetic in Python, LLM proposes
candidates only — never does maths); video import with `faster-whisper`.

---

## T15. Open technical questions

1. **Polish full-text quality.** `simple` + `unaccent` + trigram is safe default;
   whether Hunspell dictionary worth install burden needs measurement on real
   corpus.
2. **Vision model choice and cost per import.** Sets per-capture price and
   therefore rate-limit policy.
3. **Embedding model size vs. RAM.** BGE-M3 ~2.3 GB; small self-hoster on 2 GB
   VPS cannot run it. May need "remote embeddings" fallback config.
4. **Content language** (decided in `DESIGN.md` §3/§7 — translate-at-import
   toggle). Implementation question only: where does the translate step live
   in the pipeline (between structure and match, §3), and does the toggle
   default-on per instance config? Confirm before Phase 2 search lands.
5. **Queue swap.** Procrastinate vs Celery, per T6 — decide once, early.
6. **Canonicalisation on inline food creation** (`UI_DESIGN.md` open Q10).
   `POST /api/v1/foods` needs a canonical key in the user's language that the
   user did not supply. Synchronous LLM call gives a correct food on insert but
   puts a multi-second
   external dependency in a request path, against T5's "long operations never
   block". Async job keeps the picker instant but leaves the food `partial`, and
   the collision handling in T8 becomes load-bearing rather than a safety net.
   Middle option worth measuring first: attempt canonicalisation with the
   *deterministic* layers only (alias, trigram, vector over existing foods) inside
   the request, and fall back to a job only when those miss — most inline
   creations are corrections of foods that already exist, so the LLM may rarely be
   needed at all.