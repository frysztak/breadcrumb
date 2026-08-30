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
2. **AI is product, not feature.** Extraction, vision, tag suggestion,
   food-name generation, embeddings, semantic search, later planner generation.
   LLM calls must be ordinary plumbing: behind an interface, retried and
   timed out, queued when slow (T5), and metered — never a bespoke code path.
3. **Everything expensive async.** Capture pipeline = background queue, per-task
   status, retry, user-visible inbox (§10).
4. **Structured ingredient lines are crux** (`DESIGN.md` closing note). Import,
   nutrition, scaling, dedup, ingredient search all degrade together if layer weak.
5. **Multilingual by design.** Polish and English recipes side by side (no
   cross-language search — §7, distinct canonical keys; translate-at-import
   is the lever). Corpus is mixed-language, so FTS must stay tokeniser-agnostic.
6. **Blob storage day one.** Source images and videos stored as-is (§3).
7. **Frontend mirror `pennywise`.** React 19 / Vite / TS / shadcn, feature-folder
   architecture, TanStack Router + Query.
8. **Any OpenAI-compatible provider.** Instance admin points at OpenAI,
   Anthropic, OpenRouter, Ollama, vLLM. No model work is allowed to become a
   hard dependency on one vendor *or* on running a model locally (T7).

---

## T2. Stack summary

| Layer | Choice |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind v4, shadcn/ui, TanStack Router + Query |
| API | Node 24, TypeScript, Fastify, tRPC v11 |
| Contract | tRPC — types shared by import, no codegen step |
| Validation | Zod v4 (tRPC inputs, config, LLM output schemas) |
| Persistence | PostgreSQL 18 + `vchord` (VectorChord), `pg_trgm`, `unaccent` |
| ORM / migrations | Drizzle ORM + drizzle-kit |
| Background jobs | `graphile-worker` (Postgres-backed), own job state machine on top |
| Blob storage | Content-addressed store; local filesystem default, S3-compatible optional |
| LLM access | OpenAI-compatible gateway, provider configurable per instance |
| Embeddings | OpenAI-compatible `/v1/embeddings`; local model via optional sidecar (T7.3) |
| Auth | Opaque DB session tokens, HTTP-only cookies, Argon2id |
| Packaging | Docker Compose: `api`, `postgres` (+ optional `sidecar`, `rustfs`); API also runs the job runner |

---

## T3. Backend language decision

### Decision: TypeScript on Node 24, Fastify + tRPC

Reversal of an earlier draft that chose Python/FastAPI. Recorded here with the
reasoning intact, because the Python case was not weak and the reversal turns on
two specific findings.

**Finding 1: the Python-only libraries mostly evaporated under inspection.**
The Python case rested on a library table. Re-examined:

| Pipeline step | Python library | What we do instead | Cost |
|---|---|---|---|
| Recipe scraping from blogs | `recipe-scrapers` — 500+ site extractors | JSON-LD/microdata `schema.org/Recipe` parse, then readability + LLM (T6) | Real but bounded — see below |
| Reader-view extraction (§3) | `trafilatura` | `@mozilla/readability` + `linkedom` | Slightly worse on hostile pages |
| Ingredient line parsing (§4 crux) | `ingredient-parser-nlp` (CRF, English only) | LLM parse + deterministic validation, all languages | Loses an English-only cross-check |
| Unit/quantity normalisation | `pint` | Closed unit table as config rows | Near zero — see below |
| Embeddings | `sentence-transformers` in-process | OpenAI-compatible endpoint, or sidecar (T7.3) | Moves from free-at-margin to per-call, unless sidecar |
| Speech-to-text (§3, later) | `faster-whisper` in-process | Sidecar, or provider transcription endpoint | Deferred either way |
| Structured LLM output | Pydantic → JSON Schema | Zod v4 `z.toJSONSchema()` → same | None |
| Image derivatives | `Pillow` | `sharp` | Negative — `sharp` is better |

Two rows carried the whole argument and both shrank:

- **`recipe-scrapers`.** Its value is three stacked things: JSON-LD parsing
  (~50 lines in any language), normalising ragged JSON-LD (an LLM eats this,
  and cheaply — the JSON-LD blob is a fraction of reader text), and per-site
  scrapers for pages with no or broken JSON-LD. Only the third is
  irreplaceable. Recipe blogs are SEO-driven and Google Rich Results wants
  JSON-LD, so emission is close to table stakes; WordPress recipe plugins
  (WP Recipe Maker, Tasty Recipes) emit it by default and dominate both the
  Polish and English food-blog corpus. We lose the long tail, not the trunk.
  Measurement to confirm: T15.1.
- **`pint`.** Dimensional analysis we do not need. Culinary units
  (`szklanka`, `łyżka`) are not in `pint` anyway and were always going to be
  config rows (§4, `UI_DESIGN.md` §5.1 — the unit picker is a *closed set*).
  What remains is mass↔mass and volume↔volume factors, plus volume→mass via
  `food_measures`, which is Phase 3 product logic, not a library.

**Finding 2: the "optional Python" framing was solving a problem we did not
have.** The goal is that an instance runs against any OpenAI-compatible
provider (T1.8). LLM calls are HTTP — language-irrelevant. The single genuinely
Python-bound piece was the *local* embedding model, and that already needed a
remote fallback for small self-hosters. So Python was never load-bearing for
provider flexibility; it was load-bearing for one optional deployment mode.
An optional mode belongs in an optional process (T7.3), not in the language
choice for the whole backend.

**What TypeScript buys, stated plainly:**

- **No contract layer.** tRPC gives end-to-end types by import (T5). The whole
  OpenAPI-export → `@hey-api/openapi-ts` → committed `gen/` directory
  disappears, and with it the `just gen` step and the class of bug where
  generated code is stale.
- **One language across API, job runner, web, extension.** Zod schemas, unit
  tables, and domain types are literally the same objects, not two
  transcriptions of one idea.
- **Simpler process model.** The old design had a standing rule — *no CPU-bound
  model work in the API process* — because async SQLAlchemy beside
  sentence-transformers is a footgun. With embeddings behind HTTP that rule
  stops existing. `sharp` releases the loop (libvips is off-thread).
- **Distribution improves.** Mandatory path is one Node image plus Postgres. No
  2 GB model download on first run. Sidecar is opt-in for people who want local
  inference.

### Honest costs

- **Hireability signal moves the wrong way for AI roles.** The earlier draft
  picked Python partly because `FastAPI + Pydantic + pgvector + Celery-style
  workers` is close to the modal AI-backend job description. That is still
  true, and this decision gives it up. Counter-arguments, weighed: the AI work
  that is actually hard here — pipeline design, structured-output discipline,
  eval harness (T13), hybrid retrieval (T9), the matching cascade (T8) — is
  language-agnostic and demonstrable in any stack. TS full-stack is the most
  common backend posting overall. But the specific "ML/AI platform" filter
  reads Python, and this project no longer answers it. Accept knowingly.
- **Portfolio diversity drops.** `pennywise` is Go + TS web; Breadcrumb becomes
  TS + TS. Python would have added a third language. Real, and not fixable by
  argument.
- **Web import quality on JSON-LD-less sites.** The concrete loss. Falls back
  to readability + LLM, which is the path we build regardless. Degrades on
  story-heavy blogs with no structured data, and on sites with *broken*
  JSON-LD that `recipe-scrapers` special-cases.
- **English ingredient parsing loses its deterministic baseline.** The CRF was
  English-only, so the previous design had asymmetric quality (deterministic
  baseline EN, LLM + validation PL). Now both languages take the same path.
  English gets slightly worse, Polish is unchanged, and the design gets one
  story instead of two. Validation against the closed unit table stays the
  safety net in both.

### Alternatives, and why not

- **Python 3.13 / FastAPI.** Above. Reversed on Findings 1 and 2.
- **Split backend — Node CRUD + Python "ML service".** Considered and rejected.
  The split line does not match where Python is load-bearing: web fetching and
  food matching are text-munging and SQL, not ML, and would land on the wrong
  side. Worse, a Python service that touches the database means two schema
  owners (Drizzle and SQLAlchemy) drifting, and two queue systems, which
  destroys T6's transactional-enqueue guarantee. The only defensible split is
  the one adopted: a **stateless** sidecar with no database access, speaking an
  interface a remote provider can substitute for (T7.3).
- **Go.** What `pennywise` uses, buys single-binary distribution. But the
  pipeline is text-munging heavy, Go is ergonomically bad at that, and a second
  Go app teaches nothing new.
- **Bun / Deno.** Faster startup, nicer built-ins. Not worth the ecosystem
  edge-cases in `sharp`, `pg`, and `graphile-worker` for a self-hosted app whose
  bottleneck is LLM latency.

---

## T4. Data store

### Decision: PostgreSQL 18 + VectorChord, single store

One database serves relational data, full-text search, vector search, job queue.
No separate vector DB, no Elasticsearch, no Redis (initially).

Extensions: `vchord` (VectorChord — semantic search), `pg_trgm` (fuzzy food/tag
matching, title filter), `unaccent` (diacritic-insensitive Polish search),
`citext` (emails, tag normalisation).

**Vector layer: VectorChord, not bare `pgvector`.** VectorChord reuses
pgvector's *types* (`CREATE EXTENSION vchord CASCADE` installs pgvector, and
`vector` / `halfvec` columns and the `<=>` operator are unchanged) and replaces
the *index*: `vchordrq`, a RaBitQ-quantised IVF structure with autonomous
reranking, in place of HNSW. Practical consequences: index build is cheaper in
memory than HNSW at the same recall, the index is much smaller because vectors
are stored quantised, and `residual_quantization = true` is the recommended
build option for cosine distance. Because the column types are pgvector's, this
is a reversible choice — dropping back to an HNSW index is one migration and no
schema change.

Deployment is a pinned image, `tensorchord/vchord-postgres:pg18-v1.1.1`, which
is what fixes the major version at **18** rather than 17. Nothing in this design
depends on a 17-vs-18 difference; the version is pinned so that compose, CI and
the testcontainers harness cannot drift apart. Note the `pgdata` volume is not
portable across major versions — a later bump is a dump/restore, not a tag
change.

**Why not SQLite** (pennywise uses it, friendlier to self-hosters): multiple
worker processes writing concurrently, vector indexing (`sqlite-vec` works but
young), multilingual FTS. Queue alone — needs `SELECT … FOR UPDATE SKIP LOCKED`
under concurrency — argues Postgres. Accepted cost: self-hosters run two
containers instead of zero.

### Core schema sketch

Written as SQL because it is the contract; Drizzle table definitions in
`api/src/db/schema/` mirror it one-to-one.

Instance-wide (shared, per `DESIGN.md` §10):

```
users(id, email citext unique, password_hash, display_name, ui_language,
      unit_pref 'metric'|'imperial', role, disabled_at, created_at)
sessions(token_hash pk, user_id, created_at, expires_at, last_seen_at)
api_tokens(id, user_id, token_hash, name, scope, created_at, last_used_at)

recipes(id, title, language, servings, notes, state 'draft'|'reviewed',
        author_user_id, imported_by_user_id, main_image_id,
        archived_at, version int, created_at, updated_at,
        search_tsv tsvector generated, embedding halfvec(1024) nullable)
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
      embedding halfvec(1024) nullable, created_at)
food_aliases(food_id, name citext, source 'llm'|'user'|'merge')
                                               -- many per food, own language; match target
                                               -- only, never rendered (T8 step 2, merge)
food_nutrition(food_id, source, per_100, kcal, fat, saturates, carbs,
               sugars, fibre, protein, salt, fetched_at)
food_measures(food_id, kind 'package'|'piece', label, grams, source)

units(code pk, language, kind 'mass'|'volume'|'count', to_base numeric,
      display_name)                            -- closed set, config rows, replaces `pint`

sources(id, recipe_id, kind 'web'|'image'|'video', url, normalised_url,
        blob_id, reader_text, structured_data jsonb, content_sha256, captured_at)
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
- **Embeddings are nullable.** New under this design: an instance with no
  embedding provider configured (T7.2) writes NULL and keeps working with
  lexical-only search and a shortened matching cascade. The column is not a
  promise that a vector exists.
- **`sources.structured_data`** holds the raw JSON-LD/microdata `Recipe` object
  when the page had one. Kept because re-extraction after a prompt change should
  not require re-fetching the page, and because it is the eval corpus's input
  (T13).
- **Drizzle custom types.** `tsvector` and `halfvec` have no first-class Drizzle
  column type; both are declared via `customType` and the generated column is
  `.generatedAlwaysAs(sql\`…\`)`. Vector distance operators, and the `vchordrq`
  index with its `WITH (options = …)` build clause, go through `sql` templates.
  Confirm at Foundation, not later (T15.3).

---

## T5. API contract

Pennywise uses protobuf + Connect RPC with generated Connect-Query hooks. The
earlier Python draft reproduced that developer experience through OpenAPI
codegen. With one language on both sides the codegen step is unnecessary.

### Decision: tRPC v11, no generated client

`web` and `extension` import `type { AppRouter }` from `api` (workspace
dependency, `import type` only, erased at compile — no server code enters the
bundle). Renaming a procedure or changing an input schema produces red squiggles
at every call site immediately, with no build step between. Same feedback loop as
pennywise's protobuf workflow, one fewer moving part.

Consequences, accepted:

- **Not a documented public API.** tRPC is a private contract between our own
  clients. Fine here — the only third client is our own extension. If a public
  API is ever wanted, `trpc-to-openapi` over a marked subset, later, on demand.
- **Error shape is tRPC's, not RFC 9457.** Domain errors map to `TRPCError` with
  a typed `cause` code in the error formatter; the client narrows on it. Dropping
  problem+json is a loss only for a public API we do not have.

### What is *not* tRPC

tRPC is JSON-over-HTTP and bad at bytes. Plain Fastify routes handle everything
binary or browser-initiated:

```
POST   /upload                    multipart capture (@fastify/multipart) → returns job id
POST   /share                     PWA share target (§8.2) — multipart, redirects to ack
GET    /api/blobs/:id             authorised, Cache-Control: immutable (safe — content-addressed)
GET    /api/blobs/:id/thumb       derivative
```

Everything else — recipes, foods, tags, collections, jobs, notifications, admin
— is a tRPC procedure.

Router sketch, foods called out because they serve two surfaces with opposed
needs: the ingredient row picker (`UI_DESIGN.md` §5.2, latency-sensitive,
keystroke rate) and the food database screen (§9.3, browse and repair).

```
foods.list      { q?, state?, unused?, cursor }   cursor-paginated, faceted
foods.search    { q, limit }                      picker autocomplete: trigram (+ vector
                                                  when available), ranked, no facets
foods.create    { displayName }                   inline create from picker (see T8)
foods.byId      { id }
foods.update    { id, displayName }               nutrition/measures Phase 3
foods.merge     { id, intoFoodId }                admin-only
foods.usage     { id }                            recipes referencing this food

tags.list       { q?, cursor }                    with usageCount
tags.rename     { id, name }                      CONFLICT if target name exists
tags.delete     { id }                            admin-only; cascades
```

`search` deliberately separate from `list`: the picker wants ranked top-10 with
fuzzy and vector recall, the database screen wants stable filtered pagination.
One procedure serving both ends up bad at each.

Conventions:

- Cursor pagination everywhere a list can grow; `useInfiniteQuery` consumes it
  natively.
- Long operations never block: capture procedures return an `importJobId`
  immediately.
- Zod v4 schemas are the single definition of a shape — tRPC input, LLM
  structured-output schema (via `z.toJSONSchema()`), and form validation in
  `react-hook-form` all read the same object.

**Live updates.** Import inbox and notification badge must move without polling.
tRPC **subscriptions over SSE** (`httpSubscriptionLink`), one stream per user,
pushing job status transitions and notifications; TanStack Query invalidates
affected keys on receipt. SSE, not WebSockets — one-directional, survives
proxies. The tRPC layer adds automatic reconnect with `lastEventId`, so a
dropped connection replays missed transitions instead of leaving the inbox
silently stale.

---

## T6. Background pipeline

### Queue

**Decision: `graphile-worker`** — Postgres-backed, no Redis to operate (matters
for self-hosting).

Real argument, same as before and it survives the language change:
**transactional enqueue**. `graphile_worker.add_job(...)` is a SQL function, so
it is callable inside the same Drizzle transaction that inserts the
`import_jobs` row. Job can never exist without work scheduled, or vice versa.
With Redis-backed queues (BullMQ) that gap is a real source of stuck imports,
and it is the reason this is not BullMQ despite BullMQ being the more common CV
line. The queue sits behind our own `jobs/` interface, so swapping is a day's
work; nothing else in the design depends on the choice.

### Job state is ours, not the queue's

Queue library owns "run this function, retry on failure". Does **not** own
product state. `import_jobs` = source of truth for import inbox
(`UI_DESIGN.md` §3), with explicit `status` + `step` UI renders directly. Reading
the queue library's internal tables to drive a product surface is how that
surface becomes unfixable.

Steps are **separate tasks chained by job row**, not one long function, so
failure at "food matching" retries only that step and the inbox can say which
step failed in plain language.

### Capture pipeline

```
ingest → fetch/extract → structure → translate (optional) → parse ingredients
       → match foods → suggest tags → embed → dedupe check → needs_review
```

| Step | Implementation |
|---|---|
| **ingest** | Store input; images/videos hashed and written to blob store; create `import_jobs` row; return immediately (§3, decided) |
| **fetch (web)** | **Structured data first.** Parse `<script type="application/ld+json">` and microdata for `schema.org/Recipe`; store raw in `sources.structured_data`. Well-formed → deterministic map, zero LLM calls. Ragged (ingredients as objects, `HowToStep` arrays, odd `recipeYield`, ISO-8601 durations) → hand the JSON-LD blob to the LLM, which is far smaller than reader text. No structured data → `@mozilla/readability` over `linkedom` for reader text → LLM. Reader text saved as the source (§3) |
| **fetch (image)** | **Skip OCR: send the image to a vision model directly.** For a photographed handwritten card a VLM outperforms OCR→LLM by a wide margin, and it is one step instead of two. **No OCR fallback ships.** Previous draft kept `pytesseract` for instances with no vision model; that only existed because it was free in Python, and a bad transcription silently poisons the crux layer (T1.4). Image import now requires a configured vision model and says so plainly when one is absent |
| **fetch + transcribe (Instagram video)** | Recognised Reel/post URLs branch before web fetch. A checksum-pinned `yt-dlp` downloads one bounded, non-live MP4 plus caption/poster; statically linked `ffmpeg`/`ffprobe` binaries are copied from the pinned multi-arch `mwader/static-ffmpeg:9.0.1@sha256:54e55b0cb8f672870fc38ceb2e6c411855cb3b39c505f5f3b2505ee01ed5f2b7` image to merge, probe and store a compact audio derivative. A separate retryable task calls an OpenAI-compatible `/v1/audio/transcriptions` endpoint, labels caption and transcript separately, then rejoins `structure`. The original MP4 is the `video` source. Optional Netscape cookies are copied from a read-only operator secret per job because yt-dlp rewrites cookie jars. |
| **structure** | LLM with a strict JSON Schema from `z.toJSONSchema(RecipeDraft)` — response includes ISO 639-1 `language` (LLM language ID is free and accurate at recipe length), stored on the recipe; validation failure → one repair retry → step fails with a readable reason. Skipped entirely when the deterministic JSON-LD map succeeded |
| **translate (optional)** | Only when the capture's translate toggle is on (§3, default on). LLM translates title, steps, notes, and the now-structured ingredient line raw text into the instance primary language. Downstream steps (parse, match, tags) run over the translated text. Original prose is not retained. Sets `recipes.language` to the target language |
| **parse ingredients** | LLM returns structured lines for all languages — one path, not two. Deterministic layer is *validation*: units checked and converted against the closed `units` table (the picker is a closed set, `UI_DESIGN.md` §5.1; culinary units like `szklanka` are config rows, not code). Quantities must parse as numbers or ranges; anything else falls back to `quantity_raw` with NULL numerics. Unquantified lines ("to taste") persist with `quantity_min/max = NULL` and are excluded from nutrition (§4 open item) |
| **match foods** | See T8. Canonical key is in the recipe's now-current language (post-translate-or-keep) |
| **suggest tags** | LLM prompted **with the instance's existing tag list** in the recipe's now-current language, told to reuse before inventing; results normalised (casefold, trim, accent-fold) against `tags.normalised_name`. Directly attacks the tag-sprawl gap (§5) at its cheapest point |
| **embed** | Via the embedding provider (T7.2). **Skipped, not failed, when no provider is configured** — job proceeds, `embedding` stays NULL |
| **dedupe** | Normalised source URL match only (§5), backed by a unique index on `sources.normalised_url` for web sources. Match → import marked duplicate, **no new recipe, no refresh** of the existing one; user notified with a link to the library copy. No similarity-based dedup, no merge flow |

Failure policy: transient (network, 429, 5xx) → exponential backoff, capped
attempts. Deterministic (schema violation, unsupported input) → fail fast with a
user-readable message; inbox offers retry.

### Other job types

- `food_enrichment` — Open Food Facts fetch on the food's own-language
  canonical key (USDA dropped; canonical key no longer assumed English). Energy
  normalised from kJ where kcal absent. Never auto-accepts top hit below
  similarity threshold; marks food `partial` instead.
- `embedding_backfill` — re-embeds after edits, on model change, and — new
  under this design — when an embedding provider is configured on an instance
  that previously had none.
- `thumbnail` — derivative generation on upload, `sharp`.

---

## T7. AI layer

### T7.1 Provider access

Single `api/src/ai/` module. All calls go through one gateway built on the
`openai` npm SDK with **configurable base URL**, so an instance admin can point
at Anthropic, OpenAI, OpenRouter, or local Ollama/vLLM without code changes.
Config maps *task* → *model*, not code → model:

```
BREADCRUMB_LLM_BASE_URL / API_KEY
MODEL_EXTRACTION=…        # mid-tier, structured output, the quality-critical one
MODEL_VISION=…            # image → recipe; absent disables image import
MODEL_CHEAP=…             # tag suggestion, food keys + display names, classification
TRANSCRIPTION_BASE_URL=…  # optional; defaults to LLM_BASE_URL; OpenAI audio API
TRANSCRIPTION_API_KEY=…   # optional; defaults to main key on the same endpoint
MODEL_TRANSCRIPTION=…     # speech-to-text; absent makes social-video import unavailable
EMBEDDING_BASE_URL=…      # optional; defaults to LLM_BASE_URL
EMBEDDING_MODEL=…         # absent disables embeddings entirely (T7.2)
```

Requests are Zod-schema-constrained (`z.toJSONSchema()` → provider structured
output), validated on return, retried once with the validation error fed back.
No free-text parsing of model output anywhere.

### T7.2 Embeddings — remote by default, and the degradation is explicit

**Decision: embeddings come from an OpenAI-compatible `/v1/embeddings`
endpoint.** 1024-dim, multilingual (BGE-M3 or `multilingual-e5-large` class,
whether hosted or sidecar-served).

Reversal of the earlier in-process local-model decision, which is now the
sidecar (T7.3). Consequences, stated rather than buried:

- **Embedding is no longer free at margin.** Backfilling 5,000 recipes is a
  bill, not CPU minutes. `embedding_backfill` is therefore batched and rate-
  limited, and re-embed-on-edit is debounced rather than fired per keystroke-
  save.
- **Embeddings can be absent.** An instance with no `EMBEDDING_MODEL` runs. What
  it loses, precisely: hybrid search falls back to lexical-only (T9), and the
  food-matching cascade drops step 4 (T8), leaning harder on trigram and the
  LLM disambiguation step. Both are degradations, not failures. The admin
  settings screen must say which mode the instance is in — a silently
  lexical-only search is the kind of thing that reads as "search is bad" for a
  year.
- **Cross-language search is still not a feature** (`DESIGN.md` §7). Polish
  `cebula` and English `onion` are distinct foods with distinct canonical keys.
  A multilingual embedding model stays multilingual for *same-language*
  semantic search — Polish query "zupa z soczewicy" retrieves a kept-Polish
  lentil soup — but vector recall is never asked to bridge the language barrier.
  That is the user's translate-at-import decision, not the retriever's job.

### T7.3 Optional sidecar

A separate, optional container for people who want local inference or offline
operation.

**Hard rules, because they are what keep it optional:**

1. **No database access.** Stateless. It receives inputs and returns outputs.
2. **It implements the same interface as the thing it replaces** — OpenAI-
   compatible `/v1/embeddings` and `/v1/audio/transcriptions`. Anything it
   exposes that a hosted provider cannot also serve makes it mandatory by
   stealth.
3. **It owns no pipeline step.** Orchestration, retries, job state, and every
   database write stay in the API's Node job runner. The sidecar is a model host.

Contents: Python 3.13 + FastAPI + `sentence-transformers` (BGE-M3), later
`faster-whisper`. Configuration is one line — point `EMBEDDING_BASE_URL` at
`http://sidecar:8000/v1`. Not present in `docker-compose.yml` by default;
shipped as a documented override file.

Cost when enabled: ~2 GB RAM and a first-run model download. That cost now falls
only on instances that opt into it, instead of every instance (T3, distribution).

### T7.4 "RAG" — precise scope

Name it honestly: Phase 2 semantic search is **vector retrieval**, not RAG.
Nothing is generated from retrieved documents. Actual retrieval-augmented
generation appears exactly once, later: planner Mode A, where the library is
searched and, if nothing fits, a recipe is generated with retrieved recipes as
style/context. Design the retrieval service callable by both, then stop —
building a RAG framework for a search box is classic overbuild here.

### T7.5 Cost control

Every call writes an `ai_usage` row (task, model, tokens, and provider-reported
cost when available; otherwise NULL). Per-
user daily token budget and per-instance ceiling enforced in the gateway;
exceeding fails the job with a clear inbox message rather than silently queueing
forever. (Specific limits deferred — `DESIGN.md` §11 open Q2, "ignored for
now".) The budget now also covers embeddings, which under the previous design
were outside it by construction.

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
   model: a multilingual model unfiltered *will* return cross-language
   neighbours (`onion` ≈ `cebula`, distinct foods; `DESIGN.md` §7). Recipe
   language NULL (undetected) → unscoped fallback; step 5 rejects
   cross-language hits. **Skipped when no embedding provider is configured
   (T7.2)** — the cascade runs 1→2→3→5.
5. **LLM disambiguation** only when candidates are close: model picks among
   *existing* candidates or answers "new food", given recipe context ("cheese"
   in a pizza recipe ≠ "cheese" in a cheesecake).
6. **Create lazily** if new: insert `foods` row with LLM-supplied canonical
   key, display name and `language` — all in the recipe's now-current language
   (after §3 translate-or-keep) — then enqueue `food_enrichment`.

Rules that keep this honest:

- Canonical key **in the food's own language**, not English — USDA dropped, OFF
  is multilingual enough for common PL/EU ingredients (§6). A match below
  threshold stores `food_id = NULL` with `match_state = 'unmatched'` rather than
  guessing. Silent wrong matches corrupt every macro downstream (§6); an empty
  cell is recoverable, a wrong cell is not.
- Coverage ("based on 8/10 ingredients") computed from `match_state` + nutrition
  availability — no confidence scores, per product decision.
- **Without step 4, step 5 carries more weight**, which means more LLM calls per
  import and a higher `unmatched` rate on morphological variants. Track the
  unmatched rate in the eval set (T13) under both configurations so the
  degradation is a number, not a vibe.

### Foods created by hand, not by pipeline

`foods.create` from the picker is the *other* creation path (`UI_DESIGN.md`
§5.2) and does not get to skip the above. The user supplies a display name in
their own language; the canonical key is LLM-supplied in **that same language**
and drives enrichment. So the procedure runs steps 1–4 against the resolved key
before inserting, and returns an existing food if one matches. Otherwise the
picker becomes the fastest duplicate generator in the app: a user corrects a bad
match by creating `twarożek`, and canonicalisation later resolves it to a
`twarożek` that already exists.

Whether that resolution happens inside the request or in a job is open (T15.5).

### Merge

`foods.merge` in one transaction: repoint `ingredient_lines.food_id`, keep the
target's display name, demote the loser's `canonical_key` and display name to
alias rows, delete the source. Same-language pairs only — cross-language merge
rejected (`UI_DESIGN.md` §9.3). Retaining the loser's names as aliases means
future matching resolves them instead of re-creating the food; merging without
that just invites it back.

Cheap while a food is a key, names and an embedding. From Phase 3 it must also
reconcile `food_nutrition` and `food_measures`, so **build merge in Foundation**
(T14), not alongside tag merge in Phase 2.

---

## T9. Search

Hybrid, in Postgres, from Phase 2:

- **Lexical**: `tsvector` over title, steps, notes, tags, source text, plus
  matched food canonical keys and display names. No cross-language bridging — a
  Polish recipe with `cebula` is not retrievable by `onion` (`DESIGN.md` §7);
  translate-at-import is the user's lever for a unilingual library. Config:
  `simple` + `unaccent` (language-guessing setup does worse on a mixed-language
  corpus than plain unaccented tokens plus trigram). An instance may optionally
  install a Polish Hunspell dictionary; the query builder reads the configured
  config name.
- **Semantic**: VectorChord `vchordrq` index over `recipes.embedding`
  (`halfvec_cosine_ops`, built with `residual_quantization = true`); `halfvec`
  halves the stored vector, RaBitQ quantisation shrinks the index again on top.
- **Fusion**: Reciprocal Rank Fusion over both result sets. No tuning knobs
  exposed.
- **Lexical-only mode**: when no embedding provider is configured (T7.2), the
  vector arm is absent and RRF collapses to the lexical ranking. Same procedure,
  same response shape — the client does not branch. Settings screen states the
  mode.
- **Facets**: plain SQL over indexed columns and join tables — tags,
  collections, ingredient include/exclude, source kind, imported-by, draft
  state, cooked state, later nutrition ranges. Nutrition facets carry a coverage
  floor so low-coverage recipes are not silently compared (§6).

Phase 1 needs none of this. `UI_DESIGN.md` §2 recommends a client-side title
filter — do that; it is a controlled input and `Array.filter`.

**Scale (decided in `DESIGN.md` §11):** the library grid uses cursor pagination
(`created_at, id`) **and** `@tanstack/react-virtual` for the visible window —
both, not either/or. Cards load thumbnail derivatives only. Cheap now, painful
later.

---

## T10. Storage, media, auth

**Blob store.** Interface with two implementations: local filesystem (default,
zero-config) and S3-compatible (RustFS/Garage/Backblaze) via `@aws-sdk/client-s3`.
RustFS (Apache-2.0) replaced MinIO, which is no longer FOSS.
Objects keyed by `sha256`; thumbnails generated by the API's job runner with
`sharp`, stored as separate blobs. Served through the API so authorisation applies;
content-addressed keys make aggressive caching safe. Retention/quota
deliberately unimplemented (deferred per `DESIGN.md` §3) — the schema records
`size` per blob so a policy can be added without migration.

**Export (open Q3).** Worker job writes a zip: recipes as JSON + Markdown, plus
source media, plus a manifest. Cheap now because the blob layer already
enumerates everything; expensive to retrofit later, as the product doc says.

**Auth.** Opaque random session token, SHA-256 hashed at rest in `sessions`,
delivered as an `HttpOnly; SameSite=Lax; Secure` cookie — same model as
pennywise. Argon2id via `@node-rs/argon2` for passwords. **Registration:
admin-creates-users** (`UI_DESIGN.md` recommendation, adopted — smallest
surface, matches "one trusted instance"). OIDC uses Authorization Code + PKCE
behind the same session issuance; stable issuer+subject identities are stored
on the user record, and an existing local-password account is linked only when
the IdP explicitly verifies its email claim. The first successful OIDC login on
an empty instance is atomically assigned the admin role.

**Browser extension auth** = a separate problem: extensions cannot rely on
cookies to an arbitrary self-hosted origin. The extension holds a **user-issued
API token** (`api_tokens`, scoped capture-only), entered once in the extension
options page and sent as a header the tRPC client attaches.

---

## T11. Frontend

Mirrors pennywise deliberately — same libraries, same layout, same conventions,
minus the generated client.

```
web/src/
  features/          # things that change together live together
    auth/ library/ capture/ import-inbox/ review/ recipe/
    collections/ notifications/ admin/ settings/
  shared/
    components/ui/   # shadcn primitives
    components/ hooks/ lib/
  routes/            # TanStack Router file-based, routeTree.gen.ts generated
  trpc/              # client, links, TanStack Query integration
  i18n/
```

The `gen/` directory is gone. `trpc/` holds a hand-written client of maybe
thirty lines: `httpBatchLink` for queries and mutations,
`httpSubscriptionLink` for the event stream, `createTRPCOptionsProxy` from
`@trpc/tanstack-react-query` so procedures produce TanStack Query options
objects directly.

Libraries, matching pennywise's `package.json` where sensible: React 19 with
React Compiler, TanStack Router + Query + Table + Virtual, shadcn/ui on Tailwind
v4, `react-hook-form` + `zod`, `zustand` for local UI state, `i18next` (with ICU
plugin, per §7), `sonner`, `next-themes`, `lucide-react`. Storybook, Vitest +
Testing Library, Playwright.

Breadcrumb-specific additions:

- **`vite-plugin-pwa`** — required, not cosmetic: the OS share target (§8.2)
  only exists once installed. Manifest declares
  `share_target: { action: "/share", method: "POST", enctype:
  "multipart/form-data" }`; the service worker forwards the payload to the
  upload route and redirects to an acknowledgement.
  ⚠ **iOS Safari does not implement Web Share Target.** On iOS, capture is
  "open app → upload photo" or the browser extension. A platform hole, not
  something the design can route around; state it in the docs rather than
  discovering it in testing.
- **`@tanstack/react-virtual`** for the library grid (T9).
- **Ingredient row editor** = one component used by both the recipe editor and
  the review screen's extraction pane, per `UI_DESIGN.md` §5 — enforced by
  living in `features/recipe/` and being imported by `features/review/`, not
  copied.

**Browser extension** (`extension/`): MV3, plain TS built with Vite + CRXJS,
using the same tRPC client with an API-token header. Popup only — title/URL,
save button, result state. Shares `AppRouter` types with `web` by importing from
`api`, which is the concrete payoff of the single-language choice: the extension
cannot drift from the contract without failing to compile.

**Dev/prod serving**, same trick as pennywise: in dev, Fastify proxies unknown
paths to the Vite dev server (`localhost:5173`) via `@fastify/http-proxy`; in
prod it serves `web/dist` through `@fastify/static` with SPA fallback. One
origin, no CORS, cookies just work.

---

## T12. Repository layout and operations

pnpm workspaces. Flat, because there are only three TS packages.

```
breadcrumb/
  api/
    src/
      main.ts  config.ts  context.ts
      trpc/              # router, procedures, error formatter
      http/              # upload, share target, blob serving
      domain/            # services — the actual logic
      db/schema/         # Drizzle tables
      db/migrations/     # drizzle-kit
      jobs/              # queue tasks + pipeline steps
      ai/                # gateway, prompts, embeddings, evals
      search/ storage/ notifications/
    tests/
  web/
  extension/
  sidecar/               # optional Python model host (T7.3)
  docker/
  justfile
  specs/DESIGN.md specs/UI_DESIGN.md specs/TECH_DESIGN.md
```

`bun run dev` runs the API (including its job runner) and `web` in parallel via
the root workspace scripts (`bun run --parallel`, Foreman-style prefixed
output, `--no-orphans` cleanup). There is no `just gen` — that was the OpenAPI
codegen step and it no longer exists. `just db-generate` / `just db-migrate`
wrap drizzle-kit; the one-shot ops recipes (migrate/seed/admin) live in the
justfile.

**Deployment**: one Node image and one API entrypoint (`main.ts`, including the
queue runner), plus Postgres. Compose file ships in-repo; the sidecar and RustFS
are opt-in override files. Config via environment variables parsed and validated
by a Zod schema at boot — the process refuses to start on a bad config rather
than failing at first LLM call.

**Observability**: `pino` JSON logs with request id + user id (pennywise
parity), OpenTelemetry optional, `ai_usage` as the cost ledger.

---

## T13. Testing

- **Backend**: `vitest` with real Postgres via `@testcontainers/postgresql`
  (schema-dependent logic — FTS, vector, `SKIP LOCKED` — is untestable against a
  mock).
- **LLM calls behind an interface**, with recorded fixtures for unit tests.
- **Extraction eval set** — the one non-obvious piece of test infrastructure,
  and the one that matters most. A fixed corpus of ~40 saved inputs (blog HTML,
  photographed cards, Polish and English) with hand-checked expected output,
  scored on field-level accuracy: title, servings present, ingredient count,
  quantity/unit correctness, food match rate. Run on demand against the real
  model. Without this, prompt and model changes are unfalsifiable and quality
  drifts silently — the failure mode that kills AI features (§3: "silent
  auto-save destroys trust").

  Two additions forced by this design's decisions:
  1. **The corpus must be split by extraction path** — JSON-LD-deterministic,
     JSON-LD-via-LLM, reader-text-via-LLM, vision. Aggregate accuracy hides a
     regression in the reader-text path behind a healthy JSON-LD majority, and
     the reader-text path is exactly where dropping `recipe-scrapers` costs us
     (T3).
  2. **Matching is scored with and without embeddings**, so the T7.2
     degradation is a measured number rather than an assumption.
- **Frontend**: Vitest + Testing Library per feature, Playwright for the one
  flow that must work end to end (`UI_DESIGN.md` §11), Storybook for the shared
  component inventory.

---

## T14. Phase → technical work

**Foundation.** Postgres + drizzle-kit migrations, Drizzle schema, Fastify +
tRPC skeleton, sessions/auth + admin user management + API tokens, blob store +
`sharp` thumbnails, `graphile-worker` + `import_jobs` state machine, SSE
subscriptions, notification inbox, recipe CRUD, tags, manual collections, `units`
table seed, i18n scaffolding, food entity + lazy creation + enrichment jobs,
**food database screen (list, display-name edit, merge — `UI_DESIGN.md` §9.3)**,
React shell with router/query/shadcn.

**Phase 1 — Capture.** JSON-LD/microdata extraction + readability fallback; VLM
image import; structuring with schema-constrained output; ingredient parsing +
unit validation; tag suggestion; review screen; import inbox; library grid with
virtualisation and client-side title filter; PWA + share target; browser
extension.

**Phase 2 — Organisation.** Embedding provider wiring + batched backfill job
(re-embed-on-edit enqueued from Foundation queue); hybrid search + facets, with
the lexical-only fallback path; bulk operations; tag editor (rename
reject-on-collision, admin-only delete); **food merge *suggestions* from
`foods.embedding`** (mechanism already there from Foundation); archive;
duplicate-URL notice on import (no re-import); cook log; comments.
The **optional sidecar** (T7.3) ships here — it is only useful once embeddings
are.

**Phase 3 — Nutrition.** OFF fetcher hardened; unit normalisation with
piece/package weights; nutrition computation + coverage; nutrition facets;
serving scaling; shopping list with package snapping.

**Later.** Planner (deterministic macro arithmetic in TS, LLM proposes
candidates only — never does the maths); optional local `faster-whisper`
sidecar for the transcription endpoint; video-frame vision for quantities or
instructions shown on screen but never spoken.

---

## T15. Open technical questions

1. **JSON-LD hit rate on the real corpus.** The load-bearing measurement behind
   dropping `recipe-scrapers` (T3). Take 15–20 URLs actually worth importing,
   mixed PL/EN, and count pages carrying a `schema.org/Recipe` in JSON-LD or
   microdata. Above ~80% settles it. Below, revisit — the fix is a sidecar
   endpoint wrapping `recipe-scrapers`, which makes the sidecar
   quality-relevant rather than optional and is therefore a decision, not a
   patch.
2. **Polish full-text quality.** `simple` + `unaccent` + trigram is a safe
   default; whether a Hunspell dictionary is worth the install burden needs
   measurement on the real corpus.
3. **Drizzle against `tsvector` and `halfvec`.** Both need `customType` and raw
   `sql` templates for the generated column and the distance operators (T4).
   Prove it in Foundation on a throwaway migration before the schema depends on
   it. The same throwaway migration proves the VectorChord half: `CREATE
   EXTENSION vchord CASCADE`, a `vchordrq` index on a `halfvec(1024)` column,
   and an `EXPLAIN` showing an ordered `<=>` query actually uses it. Open
   sub-question: whether the pinned image requires
   `shared_preload_libraries = 'vchord.so'`.
4. **Vision model choice and cost per import.** Sets the per-capture price and
   therefore rate-limit policy. Sharper now that there is no OCR fallback: with
   no vision model configured, image import is simply unavailable.
5. **Canonicalisation on inline food creation** (`UI_DESIGN.md` open Q10).
   `foods.create` needs a canonical key in the user's language that the user did
   not supply. A synchronous LLM call gives a correct food on insert but puts a
   multi-second external dependency in a request path, against T5's "long
   operations never block". An async job keeps the picker instant but leaves the
   food `partial`, and the collision handling in T8 becomes load-bearing rather
   than a safety net. Middle option worth measuring first: attempt
   canonicalisation with the *deterministic* layers only (alias, trigram, and
   vector when available) inside the request, and fall back to a job only when
   those miss — most inline creations are corrections of foods that already
   exist, so the LLM may rarely be reached.
6. **Embedding cost at backfill scale.** Previously free (local, in-process),
   now a bill. Needs a real number for a 5,000-recipe library before Phase 2
   commits to re-embed-on-edit, and it decides how loudly the docs push the
   sidecar.
