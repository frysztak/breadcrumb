# Breadcrumb — Product Design

> Status: early product design. No technical decisions here — data shapes and
> "AI does X" described as product behaviour, not implementation.

## 1. What it is

AI-powered **recipe archive**. CRUD core (store recipes, browse, edit, tag) =
table stakes. Real value in three capabilities hard to get elsewhere:

1. **Capture from anywhere** — website, photo, screenshot, or social video
   becomes structured recipe with one share action.
2. **Organisation that survives scale** — search, faceting, collections,
   triage still work at thousand recipes. Hoard stay usable, not landfill.
3. **Automatic nutrition** — every recipe get calories/macros without manual
   entry. Doubles as browsable, filterable metadata.

Rest (tags, comments, images, later planner) exist to make those three worth
using.

Two-line version: **save everything, find it again.** Capture = why people
arrive. Organisation = why library still worth having year later.

### Positioning / who it's for

App **self-hosted, FOSS, multi-user**. Instance run by whoever deploys it
(household, friend group, community); anyone with account use it however they
like. Deployment/values decision, not market segmentation — no "target
customer" to exclude.

Two *modes of use* still describe engagement, and matter for build order
(below):

- **"The collector" (primary).** Hoards recipes from Instagram, blogs, photos of
  grandma's handwritten cards. Capture = reason they arrive; finding specific
  thing six months later = reason they stay.
- **"The optimiser" (secondary, later).** Tracks macros, has protein/kcal
  target, cooks from library, hates manual food logging. Served partly by
  automatic nutrition today, fully by planner when it lands (§11).

⚠ **Gap — sequencing, not gatekeeping.** Multi-user FOSS means everyone welcome;
does *not* remove question of what to build first and what defaults optimise
for. Capture-and-organise and optimiser's planner both large; solo/small project
builds them sequentially, and whichever goes deep first defines app for its
first year. **Decided: capture-and-organise first.** Default home surface =
**recipe library** (grid + search), not macro dashboard. Planner explicitly
deferred (§8) — later capability layered on archive, not the thing archive built
to feed.

### Multi-user shape (decided)

- Multi-user, accounts per instance.
- **Recipes = single shared instance-wide library** (option A). One pool,
  everyone see and edit everything, wiki-style.
- **Comments social by default, optionally private** (private = note to self).
- **Collections, nutrition profiles, and (later) meal plans per-user** —
  personal by nature.

Accepted trade-off of shared pool: anyone can edit anyone's recipe, so
concurrent edits and "whose recipe is this" real. Mitigations to design in:
- Keep **`author` / `imported-by`** attribution on every recipe for provenance
  (so comments and filters read sensibly), even though editing not restricted
  to that person.
- Have answer for **concurrent edits** (last-write-wins with edit history, or
  optimistic locking). Not urgent, but shared pool make it inevitable.

---

## 2. Core concepts (glossary)

Define once; recur everywhere.

- **Recipe** — central object. Title, ingredients (structured), steps, main
  image, extra images, tags, notes, source, computed nutrition.
- **Ingredient line** — *structured* row on recipe: `{quantity, unit,
  food, prep-note}` e.g. `250 g mozzarella, torn`. Free text parsed into this;
  nutrition, scaling and search-by-ingredient all depend on it existing.
- **Food** — entry in food database: canonical key (in the food's own language,
  e.g. `cebula` or `onion` — distinct foods, not aliases), nutrition per
  100 g/ml, and (see §6) a dictionary-form display name (own language) +
  typical package sizes.
  Ingredient line *references* food. Two recipes for the same dish captured in
  different languages reference two different food rows.
- **Tag** — free label on recipe (`vegetarian`, `high-protein`, `quick`).
- **Collection** — grouping of recipes. Two kinds (decided, option C):
  **smart collections** defined by tag/filter rule (dynamic), and **manual
  collections** curated by hand (like playlist).
- **Draft** — captured recipe not through review screen yet. Lives in import
  inbox (§5), searchable but visibly unreviewed.
- **Cook log entry** — lightweight "I made this (on date X)" record against
  recipe. Drives *most-cooked* / *never-cooked* views. Not meal plan.
- **Source** — preserved original recipe captured from (snapshot, image,
  video). Immutable provenance.
- **User** — account on instance. Owns collections, nutrition profile, later
  meal plans.
- **Comment** — note attached to recipe. Social/instance-visible by default;
  can be marked private (visible only to author).
- **Meal plan** *(deferred, §8)* — ordered set of meals for day (or range),
  each meal referencing recipes with per-meal serving/scaling.
- **Temporary recipe** *(deferred, §8)* — recipe existing only inside plan. Not
  in any list or search. Can be promoted to real recipe.

**Decided:** collections come in both flavours — smart (tag/filter rule) and
manual (hand-curated). Covers both mental models.

⚠ **Open (minor):** in shared library, are collections instance-wide or
per-user? Recommend **per-user** (my "Christmas favourites" ≠ yours), recipes
themselves stay shared.

---

## 3. Capture (import from anywhere)

Headline feature, front door to archive. One flow, many input types.

### Entry points

- **Browser extension** — button shares current page into app.
- **PWA share target** — app registers as OS-level share destination so
  "Share → Breadcrumb" works from browser, gallery, social apps.

Both funnel into same pipeline.

### Input types and handling

| Input | How the recipe is extracted | What's saved as source (decided) |
|---|---|---|
| Website URL | Fetch page, extract recipe from HTML/structured data | **Reader-view capture** (cleaned article text + key images) |
| Image / screenshot | OCR → text → structure | **The original image, as-is** |
| Social video (e.g. Instagram) | Caption text **+** transcribed audio, merged | **The original video, as-is** |

Images and videos stored as-is, so app needs **object/blob storage** for source
media (see §9).

### The pipeline (product view)

1. **Ingest** shared thing; detect type.
2. **Extract raw text** (scrape / OCR / caption + speech-to-text).
3. **Structure it** into title, ingredient lines, steps, images.
4. **Translate (optional)** — see below.
5. **Match ingredients** to foods in database (for nutrition + localised
   display names).
6. **Suggest tags** from (translated or original) content, in the recipe's
   now-current language, so captured recipes arrive with starting taxonomy
   instead of untagged (§5 — untagged bulk = main way hoard rots).
7. **Review screen** — user confirms/edits before save as finished recipe.
   Extraction wrong often enough that silent auto-save destroys trust.
8. **Persist** recipe + source.

**Translation at import (decided).** Capture offers a translate-into-language
toggle (default = instance primary language, defaulting on). User choice
sticks for the capture. Choosing translate runs an LLM translate **before
matching ingredients** so the whole recipe — title, steps, notes, *and*
ingredient lines — is in the target language; structuring/matching/tags then
run over the translated text. Choosing not to leaves the recipe in its source
language. Either way the structured ingredient lines reference food rows whose
canonical key is in that same language, so Polish-kept `cebula` and
English-translated `onion` are **distinct food rows**. Original source prose
is not retained after translation; the `source` entry (above table) still holds
the page/image/video provenance, but not the pre-translation text.

Steps 1–7 (excluding review) run as **background task on queue** (see §9).
Share action returns immediately; recipe lands as **draft** when job completes.
Step 7 (review) = where user picks it up.

**Capture must not block on review (decided).** Collectors capture in bursts and
curate later; import flow demanding immediate review stops people capturing.
Drafts first-class: findable in search, visibly marked unreviewed, cleanable in
bulk from import inbox (§5).

### Gaps and risks

**Legal — treated as non-issue** (decided). Self-hosted private instances
scraping and storing content for personal use don't create platform-ToS
enforcement exposure hosted SaaS would, and no re-distribution. Store full
originals freely.
  - One-line caveat: holds because instances small and private. Large
    public-facing instance re-displaying scraped third-party media would reopen
    copyright questions — out of scope for project intent, noted only so no
    surprise later.

⚠ **Video → recipe quality.** Cooking videos frequently omit quantities
("add some flour") or show without saying. Audio transcription won't recover
on-screen text or visual amounts. Expect low-confidence extractions from video;
review step must surface *what's missing*, not just what was found. True
quantity recovery needs visual understanding of video, not just STT — flag as
stretch capability, not MVP.

Storage backend required (blob storage, §9); reader-view text small but
stored images and especially videos large and accrue forever. Archive built for
hoarding makes this *when*, not *if*. Retention/quota **deferred — not a
concern now**; default keep-indefinitely, revisit at scale.

**Duplicate detection — moved to §5.** Handling belongs with organisation.
Decision in §5: URL-keyed only, no general merge — so capture pipeline only
needs to normalise the source URL and let the import step check it.

---

## 4. Recipe model

Recipe has:

- Title
- **Structured ingredient lines**
- Ordered steps
- Main image + additional images
- Tags → collections
- Comments (social by default, per-comment visibility; private comment =
  personal note to self)
- Source (provenance)
- Servings / yield
- Computed nutrition (per serving and total)
- Cook log (zero or more "made this" entries)
- State: draft (unreviewed) or reviewed

**Serving scaling = recipe-level feature, not planner one (decided).**
"Show this at 6 servings" scales quantities and nutrition in recipe view and in
any shopping list. Needs no constraint solving, pays off immediately in
browse-and-cook product.

### Gaps

⚠ **Servings mandatory and easy to forget.** Nutrition and scaling are
*per serving*. Recipe without reliable serving count makes every downstream
number meaningless. Extraction must capture it; review screen must force value.

⚠ **Ingredient parsing = crux of whole app.** Import, nutrition, scaling and
search-by-ingredient *all* depend on turning "a splash of olive oil" and
"2 duże cebule" into `{quantity, unit, food,
note}`. Single highest-risk component. Non-quantified ingredients ("to taste",
"a pinch", "some") need defined behaviour (excluded from nutrition? assigned
nominal amount?).

⚠ **Unit normalisation.** "1 onion", "1 cup flour", "a knob of butter" must
become mass/volume to compute nutrition. Needs per-food density and piece-weight
data (1 medium onion ≈ 110 g) — *third* dataset beyond nutrition and package
size. Underestimated in original description.

---

## 5. Organising the hoard

Second headline feature, and one deciding whether archive worth keeping.
Capture makes pile; this section makes pile navigable.

**Design premise:** failure mode of recipe hoard not running out of space, it's
**never finding thing again** — and its twin, **never cooking any of it**. Every
feature here targets one of those two.

### Finding

- **Search over everything**: title, ingredients, steps, notes, tags, comments,
  source text. Substring/keyword search = baseline, must be fast.
- **Semantic search** on top: "that thing with broccoli and mozzarella", "the
  soup I saved after the trip". Search mode collector actually uses, because
  they remember recipes by *impression*, not title.
- **Faceted filtering**, combinable with search: tag, collection, ingredient
  includes/excludes, servings, source type (web/image/video), imported-by,
  nutrition ranges (kcal, protein), draft-vs-reviewed, cooked-vs-never-cooked.
- **Sorting**: recently added, recently cooked, most cooked, title, and
  **never cooked** (backlog view).
- **Provenance browsing**: "everything from Instagram", "everything from this
  blog", "everything I imported". Falls out of source + attribution data
  already existing (§1, §3).

### Curating

- **Collections**, smart and manual (§2). Smart collections = how rule
  ("everything tagged `quick` under 600 kcal") becomes permanent shelf.
- **Tags**, with autocomplete against existing tags at type time, LLM-suggested
  tags at import (§3), and **tag editor** (rename, delete) as first-class
  operation.
- **Bulk operations** on multi-selection: tag, untag, add to collection,
  archive, delete. Non-negotiable at hoard scale — curating 400-recipe backlog
  one recipe at a time doesn't happen.
- **Import inbox** — queue of drafts and failed imports (§9). Visible,
  drainable surface, not hidden state flag.
- **Archive vs delete** — archived recipes leave default grid but stay
  searchable and keep media. Collectors delete almost nothing; give them softer
  verb so they don't hoard *and* fear pruning.

### Deduplication (decided: URL-keyed notice only — no re-import, no merge)

Re-sharing the **same source URL** is the only duplicate case worth handling,
and it's common for collectors. Notice, not feature.

- **At import**, normalise the source URL (strip tracking params, etc.) and look
  up existing recipe with matching source URL.
- **Match found** → **no re-import, no refresh.** Import marked duplicate, user
  notified and pointed at the existing recipe. Library copy is curated truth —
  re-extracting over it would silently discard reviewed edits. Provenance entry
  for the URL is already there.
- **No match** → new recipe, regardless of how similar it looks to others.
  Two recipes from two different URLs (or image/video captures with no URL)
  stay separate. Folk collectors want both; auto-suggesting merges = wrong
  default for an archive.

**No general merge operation.** No "this looks like that" dialog, no
keep-both/merge/discard surface, no field-winning rules. The destructive
cross-user case (I delete a recipe you commented on) doesn't arise, because no
import path ever touches an existing recipe — same-URL shares are rejected with
a notice, not applied.

Two photos of grandma's same card → two recipes. Acceptable; out of scope to
reconcile, and far less common than re-share of a link.

### Gaps and risks

⚠ **Tag sprawl in shared library.** Free tags plus multiple users plus
LLM-suggested tags converge on `quick`, `Quick`, `fast`, `szybkie` as four
distinct tags. **Tag editor** (Phase 2) = floor: **rename** a tag (rejected if
target name already exists — forces explicit choice, prevents accidental merge),
and **delete** a tag (admin-only — removes it from every recipe in the shared
library, affects all users). **Normalising** suggested tags against existing
ones before offering them (casefold/trim/accent-fold against
`tags.normalised_name`, §5) = the cheap layer that prevents most sprawl at
source. Aliases deferred — single canonical name per tag for now.

⚠ **Open (suggestion language).** Polish recipe → Polish tag, English tag, or
both? Interacts with content-language question (§7). Undecided.

⚠ **Semantic search refresh (decided).** Local embedding model (§9, T7)
makes per-embed cost = queue time, not API spend. **Every recipe edit enqueues
a re-embedding background task** (same queue as capture, T6), so the
vector index stays fresh without any user-facing latency. **One-off batched
backfill job** runs at Phase 2 launch (and on any model swap) to embed the
existing library; queued behind live work so it doesn't starve capture.

⚠ **Scale of grid (decided).** Thousand recipes with images = **server cursor
pagination + client virtualisation both** (not either/or), thumbnail derivatives
rather than full media, and search that doesn't degrade. Cheap to design for
now, painful later.

---

## 6. Nutrition & the food database

Recipe nutrition computed by summing each ingredient line's food × amount, then
dividing by servings. In hoarding-first product it earns place twice: as
information on recipe page, and as **filterable metadata** in library (§5) —
"high-protein, under 30 minutes, vegetarian" = browse query long before
planning constraint.

### Nutrient set & display basis (decided)

Track **EU nutrition-label set** per food (per 100 g/ml): energy (kcal), fat, of
which saturates, carbohydrate, of which sugars, fibre, protein, salt. Matches
PL/EU labels and what Open Food Facts provides.

Display **per-serving by default**, with toggles to **per-100 g** and
**whole-recipe total**.

### Each food carries several datasets, not one

1. **Nutrition** (set above).
2. **Package sizes** (mozzarella ball = 250 g) — for shopping lists (§5-8) and
   practical scaling.
3. **Piece/portion weights** (1 egg ≈ 55 g, 1 onion ≈ 110 g) — for unit
   normalisation.
4. **Display name** (§7) — one plain (dictionary-form) name in the food's own
   language. No case/number forms; see §7.
5. **Scaling class** (`bulk` | `seasoning`) — only needed by planner (§8);
   captured at food-creation time anyway since cheap LLM guess.

### Lazy creation model (decided)

Foods **created lazily as they first appear in recipes** — no big upfront
import. On first sighting of new food:

1. **Background task** attempts fetch of nutrition (and any available package/
   piece data) from external sources.
2. **Display name** generated by LLM at food creation, in the food's own
   language — one dictionary-form name, no morphology.
3. If any required data still missing after that, raise **notification** asking
   user to fill it in (see §9 notifications).

External source to draw from (nutrition mainly): **Open Food Facts** (European,
branded/packaged, ODbL — check attribution/share-alike obligations).
Package sizes and piece weights have no clean source — expect fetch to often
come back empty, which is exactly what routes food to "fill me in"
notification.

**Canonical key = food's own language, not English.** A Polish recipe kept in
Polish produces `cebula`; an English-translated capture of the same dish
produces `onion`. Matching queries OFF in the food's canonical-language term;
OFF multilingual coverage handles common Polish ingredients, fills where it
can, and routing to "fill me in" notification otherwise. **Never auto-accept
top hit** — OFF full-text ranks by lexical overlap (Polish `cebula` query
returned onion-flavoured *wafers*), and kcal stored inconsistently (kJ /
multiple entries) so can read as null for foods that have it. Coverage
indicator + override UX = safety net for these silent-corruption cases.

### Gaps

⚠ **Accuracy stance (decided — coverage, not confidence).** Computed nutrition
always estimate. Rather than vague confidence %, show concrete **coverage
indicator** — e.g. "based on 8/10 ingredients" when some can't be matched or
lack data — and allow **per-ingredient override** of matched food. Cooking
losses (evaporation, fat drain-off) **out of scope**.

⚠ **Ingredient → food matching fuzzy.** "cheese" → which cheese? "milk" → what
fat %? Wrong matches silently corrupt every macro. Review step must show *which
food* each ingredient matched to, and make re-matching easy. This is what
coverage indicator and override UX above address.

⚠ **Nutrition filters inherit coverage problem.** Filtering library by
"≥30 g protein" over recipes with partial ingredient coverage will quietly
include and exclude wrong recipes. Nutrition facets must respect coverage — at
minimum, don't silently treat low-coverage estimate as comparable number.

---

## 7. i18n and ingredient rendering

UI strings via standard catalogue (ICU), per-user language. Interesting part =
**dynamic content**: ingredient lines whose quantities change (serving scaling
§4, shopping-list aggregation §8).

### The problem, and why it's dropped

In morphologically rich languages the number governs the noun's form, and not
linearly: `1 jajko`, `2 jajka`, `5 jajek`, `22 jajka`, `25 jajek`. Mass/volume
adds a second rule (`250 g twarog**u**` — genitive singular). Rendering a
grammatical *sentence* fragment therefore needs per-noun forms per language.

Worth separating two halves, because only one is hard:

- **Number → which form.** Solved, off the shelf. CLDR plural categories via
  ICU (Polish: `one`/`few`/`many`/`other`). No per-language logic to write.
- **The forms themselves.** A **lexicon** problem: case/number forms for every
  food noun in every enabled language. Cost scales `foods × languages`,
  generation is LLM-only for borrowings and brand names (*mozzarella*), and
  correctness is unverifiable without a native speaker per language. Confirmed
  open risk the original spike couldn't close.

Payoff is asymmetric: correct declension is invisible, wrong declension is
conspicuous. Not a good trade for a headline dependency.

### Decided: invariant rendering, no declension

Ingredient lines render as **quantity / unit / food columns, food always in
dictionary (nominative) form** — never inflected into running text:

```
mozzarella      250 g
cebula            2 szt.
jajko             5 szt.
```

Grammatically neutral in every language, at every scale factor, permanently.
Same convention printed cookbooks already use. Prep-note (`roztrzepane`,
`torn`) renders as its own trailing column, not glued into an inflected phrase.

Consequences:

- **Food entity carries no grammatical forms** — only one display name, in the
  food's own language (§6). LLM generates a plain name, which is a task it does
  reliably.
- No form-correction UX, no per-language quality tiering, no rule-based
  fallback to design.
- Serving scaling (§4) and shopping lists (§8) get dynamic quantities for free —
  the food column simply never changes.
- Adding a language costs nothing on the food side — names live in the food's
  own language only.

Cost accepted: `5 jajek, roztrzepanych` reads more naturally as prose than a
table row does. Judged not worth a `foods × languages` lexicon with no
verification path.

### Language model (decided: "all languages")

Unchanged in shape, cheaper in content:

- **Instance-level enabled-languages list** (set by admin) defines UI language
  choices and the translate-at-import target (§3). It drives nothing on the
  food side — foods carry one display name in their own language.
- Each **user picks their UI language** from the enabled set.
- Adding a language costs UI catalogue work only; food data is untouched.

⚠ **Content language (decided).** Translation is a capture-time choice, not a
post-hoc per-user affordance — see §3 "Translation at import". Recipes live in
whatever language they were captured in after the user's translate-or-keep
decision: a library may hold Polish and English recipes side by side. There is
no on-demand translation surface later; re-capturing or editing in place are
the levers. Ingredient lines are part of the translation (when chosen),
structured against food rows whose canonical key is in the recipe's
now-current language (§6) — so translation *does* change which food row an
ingredient references, by design.

⚠ **Units/locale (decided).** Language ≠ region ≠ unit preference — separate
concerns. **Per-user unit preference, default metric**, decoupled from UI
language. **Rendering-only:** all quantities stored SI (grams, millilitres);
the toggle rescales masses (g↔oz) and volumes (ml↔fl oz) at view time across
every surface that shows them (recipe detail, shopping list, nutrition
facets). No volume↔weight conversion (would need density data most foods lack);
no per-recipe override.

⚠ **Cross-language search = not a feature (decided).** Polish `cebula` and
English `onion` are distinct foods with distinct canonical keys (§6). Searching
`onion` finds only recipes whose ingredients reference the English `onion`
row; it does not surface the `cebula` recipe. Likewise a Polish query won't
retrieve English recipes. This is accepted, not solved — the translate-at-
import toggle (§3) is the user's lever if they want a unilingual library.

---

## 8. Shopping lists

**In scope, and independent of planner (decided).** Shopping list generated from
**any ad-hoc multi-selection of recipes** — "these five, at these serving
counts" — not only from saved meal plan. Aggregates across selection, snaps to
package sizes, renders in the same invariant column layout as recipe view (§7).

Payoff of whole ingredient/food pipeline, and lands in browse-and-cook product
without any constraint solving. Saved plans (§9), when they exist, become just
another source of selection.

---

## 9. The meal planner (deferred)

Previously centrepiece; now **later capability layered on archive**. Archive not
built to feed it, and nothing in Phases 1–3 blocks on it. Prior design work kept
here so decisions aren't relitigated.

### Mode A — single-recipe search/suggest

> "a vegetarian meal with broccoli and mozzarella"

Search shared library semantically for matches; return match if one exists,
otherwise generate suggestion (temporary recipe). **Note:** search half of
Mode A now delivered by §5 semantic search. What's left here = only
*generate a recipe that doesn't exist* half.

### Mode B — constrained daily (or multi-day) plan

> "plan tomorrow: ~3000 kcal, 100 g protein, 3 meals, include Skyr at lunch,
> avoid tofu (ran out)."

Planner must parse request into structured constraints, **select** existing
recipes that fit, **adapt** near-misses into temporary recipes, **invent** only
when nothing adapts, respect package practicality, and return day user can save.

### The core design tension

Hitting numeric targets = **constraint-satisfaction** problem; LLMs unreliable
at arithmetic and hard numeric constraints, but good at parsing messy language
and inventing appetising recipes. **Product implication:** arithmetic (summing
macros, snapping to package sizes, checking targets) must be **deterministic and
verifiable**, with LLM proposing candidates and generating novel recipes — not
doing maths. Show actual totals against targets.

### Decisions retained

- **Tolerance:** ±10%, hardcoded. Plan view shows actuals against targets.
- **Scaling classes:** `bulk` (proteins, veg, grains, dairy) scales linearly;
  `seasoning` (salt, spices, herbs, leavening) does not — flagged for review.
  Adapt caps scale factor at ~0.5×–3×; beyond that, invent instead. Unknown
  foods default to `bulk`, flagged. Class set at food-creation time (LLM guess),
  user-correctable.
- **Generated-content guardrails (minimal):** visibly **label** AI-generated
  recipes and estimated nutrition; enforce user's **allergy/diet excludes** on
  generated content. Nothing heavier, given personal self-hosted use.
- **Preferences:** persistent profile (diet, allergies, standing dislikes) plus
  per-prompt one-off constraints; profile allergies **hard**.
- **Inventory/pantry:** out of scope. Ad-hoc excludes only.
- **Temporary recipes:** created by adapt/invent, invisible to lists and search,
  carry provenance, promotable to real recipes, deleted with parent plan unless
  promoted.

⚠ **Under-determined problems (still open).** Define behaviour when no solution
exists within ±10% (relax which constraint? ask? best-effort with gap
highlighted?). Recommend **best-effort + highlight the miss**.

---

## 10. Cross-cutting concerns

- **AI cost.** OCR, speech-to-text, extraction, tag suggestion, and **semantic
  search embeddings** = per-use paid operations, and hoarding-first product
  drives capture volume up by design. Need cost model and rate limits,
  especially for video transcription and embedding backfills over large
  library.
- **Background task queue (decided).** All capture work — scraping, OCR,
  speech-to-text, extraction, ingredient matching, tag suggestion, embedding —
  runs as **background tasks on queue**, not inline with share action. User
  shares something, gets immediate "processing" acknowledgement, and recipe
  appears as draft when job finishes. Needs: per-task **status** (queued /
  running / needs-review / failed), **retry** on transient failure, and import
  inbox (§5) to see in-flight and failed imports.
- **Latency.** Given queue, slow video transcription fine — surface
  **progress/status**, never blocking spinner. Search, by contrast, on
  interactive path and must stay fast as library grows.
- **Notifications / inbox (needed).** Several flows produce async results user
  must see: import ready for review, import failed, possible duplicate detected,
  and **"a new food is missing data — please fill it in"** (§6). Lightweight
  in-app notification/inbox required, tied to task queue.
- **Object/blob storage (needed).** Source images and videos stored as-is (§3),
  so app needs blob storage, thumbnail derivatives for grid, and way to serve
  media back.
- **Offline (PWA).** PWA install remains (share target depends on it), but
  **no offline mode yet** — Phase 1 ships online-only; recipe reads need
  connectivity. Honest offline banner rather than silent failure. Offline
  read scope deferred.
- **Data ownership / export.** Hoard people invest years in makes export core
  promise, not nicety — including source media, not just recipe text. Cheap to
  promise early, painful to retrofit.
- **Accounts & sync.** Multi-user requires accounts and auth from day one, plus
  cross-device sync (share from phone, cook from tablet).
- **Instance administration.** Self-hosted multi-user needs admin role: user
  management, and — since comments social — light moderation/removal tools.
  Scope small (one trusted instance, not open internet), but non-zero.
- **Shared vs. per-user data.** **Recipes and food database instance-wide**
  (curation cost shared — clear win of multi-user). **Collections, nutrition
  profiles, cook logs, and later meal plans per-user.**

---

## 11. Decisions & open questions

### Decided

- **Product focus:** capture-and-organise first; archive = product, planner =
  later layer (§9).
- **Deployment:** self-hosted, FOSS, multi-user; accounts per instance.
- **Recipes:** single shared instance-wide library (option A).
- **Food database:** instance-wide; **foods created lazily** as they appear in
  recipes, with background fetch (Open Food Facts) + LLM-generated localised
  display names + fill-in notification when data missing. **Canonical key in
  the food's own language** (USDA dropped — `onion` and `cebula` are distinct
  foods, not aliases).
- **Comments:** social by default, per-comment private option.
- **Collections:** both smart (rule) and manual; per-user.
- **Cook logs / nutrition profiles / collections / (later) meal plans:**
  per-user.
- **Legal:** non-issue for private self-hosted instances; store originals freely.
- **Capture processing:** background tasks on queue with status + retry; imports
  land as **drafts** and never block on immediate review.
- **Build order:** capture, then organisation, then nutrition; planner last.
  Default home surface = recipe library grid + search.
- **Source capture:** web = reader view; image/video = stored as-is (needs blob
  storage).
- **Organisation:** search (keyword + semantic) with facets; bulk operations;
  tag editor (rename, delete); archive as distinct action from delete; import inbox; cook
  log with never-cooked/most-cooked views.
- **Duplicates:** URL-keyed notice only. Normalised source URL match → no
  re-import, no refresh; user notified and pointed at the existing recipe. No
  general merge, no similarity-based dedup.
- **Nutrient set:** EU-label set; displayed per-serving by default (+ per-100 g,
  total). **Accuracy:** coverage indicator + per-ingredient override; no
  cooking-loss modelling. Nutrition doubles as library facet.
- **Serving scaling:** recipe-level feature, independent of planner.
- **Shopping list:** in scope, generated from any ad-hoc recipe selection —
  does not require planner.
- **Languages:** "all languages" via instance-level enabled list; per-user UI
  language. **Ingredient lines rendered invariantly** (quantity / unit /
  dictionary-form food) — **no declension**, no grammatical forms on Food, only
  one LLM-generated display name per food (its own language). **Recipe content language**
  chosen at capture (translate toggle, §3) — no on-demand translation later.
  **Cross-language search is not a feature** — distinct canonical keys per
  language (`onion` ≠ `cebula`); translate-at-import is the lever.
- **Planner (when built):** ±10% tolerance; `bulk` vs `seasoning` scaling
  classes with ~0.5×–3× adapt cap; AI-generated content labelled and
  allergy-filtered; persistent profile + per-prompt overrides; no pantry
  tracking; temporary recipes deleted with their plan unless promoted.
- **Concurrent edits:** last-write-wins.
- **Semantic search refresh:** every recipe edit enqueues a re-embedding
  background task (same queue as capture); one-off batched backfill at Phase 2
  launch and on model swap. Local embedding model (T7) makes this queue time,
  not API spend.
- **Library grid scale:** server cursor pagination **and** client
  virtualisation both; thumbnail derivatives, not full media.
- **Tag hygiene:** `tags` table instance-wide; LLM suggestions normalised
  against existing `normalised_name` before offering. **Tag editor** (Phase 2)
  = **rename** (rejected if target name exists — no accidental merge) and
  **delete** (admin-only — removes tag from all recipes). No aliases for now.
  **Tags generated in recipe's now-current language** (translated or original)
  at capture — no separate suggestion-language question.
- **Units/locale:** **per-user** unit preference, **default metric**,
  decoupled from UI language. **Rendering-only** — quantities stored SI, toggle
  rescales masses (g↔oz) and volumes (ml↔fl oz) at view time across all surfaces.
  No volume↔weight conversion.
- **Offline:** PWA install stays (share target depends on it); **no offline
  mode yet** — Phase 1 online-only. Offline read scope deferred.

### Still open

1. **External food-data sources** — OFF only now (USDA dropped). Doesn't
   matter at this point; ODbL attribution and package/piece-weight gaps
   revisit later.
2. **AI cost controls** — rate limits, esp. video STT and embeddings. Ignored
   for now.
3. **Data export**, including source media. Deferred.
4. **Planner: under-determined plans** — behaviour when nothing fits ±10%;
   hard-vs-soft target semantics. Deferred.

---

## 12. Suggested phasing

Not timeline — dependency order.

**Foundation (nothing works without these):**
- Structured ingredient model + parser.
- Food entity + **lazy creation** pipeline (background fetch, LLM localised
  display names, fill-in notifications).
- Accounts/auth, task queue, blob storage, notification inbox.
- Recipe CRUD, tags, collections, UI-string i18n (ICU) + invariant ingredient
  rendering (§7).

**Phase 1 — Capture:**
- Website import (reader view) + review screen.
- Image/OCR import.
- Source storage (as-is media) + thumbnails.
- Drafts + import inbox.
- Default surface: recipe library grid.
- Social video import MVP: Instagram caption + speech-to-text merge, original
  video retained, and low-confidence/missing quantities surfaced in review.
  Visual recovery of on-screen-only details remains later.

**Phase 2 — Organisation (the point of the archive):**
- Keyword search across recipe text; sorting.
- Faceted filtering (tags, collections, ingredients, source, imported-by,
  draft state).
- Bulk operations; tag editor (rename reject-on-collision, admin-only delete);
  archive.
- Duplicate-URL notice on import (same-URL share → no re-import; user notified
  + linked to existing recipe).
- Cook log + never-cooked / most-cooked views.
- Semantic search (capability making large hoard actually navigable).

**Phase 3 — Nutrition:**
- Ingredient→food matching, unit normalisation, per-serving/100 g/total
  nutrition with coverage indicator + per-ingredient override.
- Nutrition facets in library; serving scaling.
- Shopping list from ad-hoc recipe selection.

**Later / stretch:**
- Planner Mode A (generate when nothing in library fits).
- Planner Mode B (constrained daily plans) — deterministic macro maths +
  package snapping + scaling classes + adapt/invent + temporary recipes.
- Social-video visual quantity/on-screen-text recovery (caption + audio MVP
  ships earlier).
- Hard-vs-soft target semantics; per-user unit preferences.

---

### One structural point to internalise

Three features — capture, organisation, nutrition —
**all bottleneck on same thing: correct, structured, food-database-linked
ingredient line.** Search by ingredient, dedup by ingredient-set similarity, and
macros degrade together if that layer weak. Foundation; treat as first-class
problem, not plumbing. (Dropping declension removes a fourth dependent, but does
not lighten this layer at all — it is still the crux.)
