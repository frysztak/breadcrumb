# Breadcrumb — UI Design (Phase 1)

> Status: screen and component inventory. Companion to `DESIGN.md`; section
> references (§n) point there. **No styling, no layout specifics, no visual
> language** — design system separate. This doc answer: *what surfaces exist,
> what each responsible for, what state each can be in*.

## 0. Scope

`DESIGN.md` §12 splits work: Foundation → Phase 1 → Phase 2 → Phase 3.
**Foundation carry own UI** (auth, recipe CRUD, tags, collections,
notification inbox). Phase 1 unusable without it. So this doc cover
**Foundation + Phase 1 together**. Every screen tagged `[F]` or `[P1]`, split stay visible.

**Not** here — later phases own them:

| Deferred | Phase | Consequence for Phase 1 UI |
|---|---|---|
| Search, facets, sorting | 2 | Library grid no query surface (see §2 gap) |
| Bulk operations, archive, tag editor | 2 | All curation one-recipe-at-a-time |
| Duplicate-URL notice | 2 | Review screen need reserved slot, nothing more |
| Cook log, never-cooked views | 2 | No "made this" control on recipe detail |
| Nutrition display, coverage indicator, food nutrition/measures editor | 3 | Ingredient rows show matched food, no macros; food database (§9.3) lists foods but cannot edit their nutrition |
| Serving scaling | 3 | Recipe detail show servings as static number |
| Shopping list | 3 | — |
| Planner | later | — |

Phase 1 target: **capture something, see it land, fix what extractor got
wrong, read back later.** Nothing else.

---

## 1. Shell and global surfaces

### 1.1 App shell `[F]`

Persistent frame around every authenticated screen.

Responsibilities:
- Primary navigation: **Library** (home), **Import inbox**, **Collections**.
- Global **Add recipe** action (§1.3) — reachable from every screen. Capture is front door.
- **Notification indicator** with unread count (§1.4).
- User menu: UI language switch, settings, logout.

States: authenticated / unauthenticated (shell absent), offline (§10 — honest
banner only; no offline mode in Phase 1).

### 1.2 Auth `[F]`

- **Login.**
- **Account creation.** ⚠ Open: self-hosted instance means registration policy
  is decision — open signup, invite link, or admin-creates-users. `DESIGN.md`
  say "accounts per instance", never pick. UI differ materially between
  three. Recommend **admin-creates-users** for Phase 1: smallest surface,
  match "one trusted instance" (§10).
- **Profile / settings**: UI language (from instance-enabled set, §7),
  **unit preference (metric | imperial, default metric — rendering-only,
  §7)**, password. Toggle applies to every surface that renders quantities.

### 1.3 Add recipe entry point `[P1]`

Single action, several inputs. Modal or dedicated screen — either work.

- **Paste URL** → queue web import, or the video branch for a recognised
  Instagram Reel/post or YouTube video URL.
- **Upload / drop image** (also camera capture on mobile) → queue OCR import.
- **Start blank** → open recipe editor (§5) with empty recipe. Manual entry
  is Foundation CRUD, not capture, but belong behind same button — users don't distinguish.
- **Translate to «instance primary language»** checkbox (default on, sticky
  per user). Applies to URL (including social video) and image paths — when
  on, pipeline runs an LLM translate step before ingredient matching (§3).
  Start-blank ignore it;
  user types in whatever language they like.

On submit for two queued paths: **immediate acknowledgement, never blocking
spinner** (§10 latency). Dismiss straight back to where user was,
toast pointing at import inbox.

### 1.4 Notification inbox `[F]`

Lightweight list, tied to task queue (§10).

Notification kinds in Phase 1:
- Import ready for review → deep-link to review screen (§4).
- Import failed → deep-link to inbox row with retry.

Suppressed until later phases: *possible duplicate detected* (Phase 2),
**"new food is missing data — please fill it in"** (Phase 3).

⚠ **Recommendation:** don't ship food-fill-in notification in Phase 1. §6
put it in Foundation lazy-creation pipeline, but nutrition unbuilt — notification
ask user for data entry nothing consumes yet. Generate food records; stay quiet
about gaps until Phase 3.

Per-notification state: unread / read. No grouping needed at Phase 1 volume.

---

## 2. Library `[P1 — default home surface]`

Grid of recipe cards. Default landing screen after login (§1, decided).

**Recipe card** show: thumbnail (derivative, not full media — §5 scale gap),
title, **draft badge** if unreviewed, imported-by attribution, source-type icon
(web / image / video). Nothing else — tags, macros, cook counts are later phases.

Screen states:
- **Populated.** Sorted by recently-added (only sort in Phase 1).
- **Empty (fresh instance).** Highest-value empty state in app — new deployment
  show this first. Should push straight into capture: install browser extension,
  install PWA, paste URL.
- **Loading** — skeleton cards.
- **Growing.** Pagination or virtualisation from day one (§5). Cheap now,
  painful to retrofit.

⚠ **Gap — Phase 1 library has no way to find anything.** §12 put all search in
Phase 2, so Phase 1 grid is scroll-only. Fine at 20 recipes, useless at 200.
Capture-first build order means recipes accumulate *before* search exists.
**Recommend pulling minimal client-side title filter into Phase 1** — single
text input, title-substring only, no facets, no backend work. Not Phase 2 search
feature; insurance against grid becoming unusable during phase that fills it.

---

## 3. Import inbox `[P1]`

Drainable queue of in-flight, failed and unreviewed imports (§5 — "visible,
drainable surface, not hidden state flag"). Distinct from notification
inbox: notifications are events, this is work-in-progress.

Row show: source thumbnail or URL, detected type, **task status chip**
(queued / running / needs-review / failed), timestamp, imported-by.

Row actions by status:
- `needs-review` → **Review** (§4).
- `failed` → **Retry**, **Discard**, failure reason in plain language.
- `queued` / `running` → progress only, no action.

Screen states: empty (nothing in flight — goal state), populated, all-failed.

Bulk selection is Phase 2. Accepted: Phase 1 drain one row at a time.

---

## 4. Review screen `[P1 — centrepiece]`

Where extraction get corrected before draft become real recipe. §3 make
this non-optional: "extraction wrong often enough that silent auto-save destroys
trust."

Two panes:

**Source pane (read-only).** Reader-view text for web imports; original image
with zoom/pan for photo imports; playable original plus caption/transcript for
video imports. Ground truth user check against.
Must stay visible while editing.

**Extraction pane (editable).** Same form as recipe editor (§5), plus
review-only affordances:
- **Servings — required, cannot save without it** (§4 gap). Nutrition and
  scaling are per-serving; recipe without it poison everything downstream.
  Blocking validation, not warning.
- **Missing-data summary.** Surface *what extractor didn't find*, not only
  what it did (§3): ingredient lines with no quantity, no servings, no steps,
  unmatched foods. §3 raise this for video; apply to OCR of photographed
  handwritten card just as hard.
- **Suggested tags** as accept/reject chips (§3 step 5).
- **Reserved slot for duplicate-URL notice** — "already imported from this URL
  on «date» — view recipe" (§5). Notice only: no re-import, no refresh, no
  merge/discard dialog. Phase 2 fill it; leave space.

Actions: **Save as reviewed**, **Keep as draft** (leave in inbox, changes
persisted), **Discard import**.

⚠ **Two-pane layout doesn't survive a phone.** Capture happen on phone (share
sheet, camera), so review will be attempted there. Need stacked or tabbed
source/extraction arrangement, not squeezed desktop layout. Structural
requirement, not styling one.

---

## 5. Recipe editor `[F]`

**Same component as review screen's extraction pane**, different mode.
Build separately = guaranteed drift. Differences are additive:
review add source pane, missing-data summary, suggested-tag chips,
draft/discard actions.

Fields:
- Title.
- Servings / yield (required).
- **Ingredient lines** — ordered, editable rows, reorderable, insertable,
  deletable (§5.1).
- **Steps** — ordered text blocks, reorderable.
- **Images** — uploaded set with one designated **main image**.
- **Tags** (§5.3).
- Notes.
- Source — read-only, shown for provenance, never editable.

Concurrent edits are last-write-wins (§11). Shared library means save can
silently overwrite someone else's edit. Phase 1 do minimum: no locking, no
history. ⚠ Worth at least "this recipe changed while you were editing" notice
if cheap; otherwise known accepted loss.

### 5.1 Ingredient row editor `[F]`

Highest-traffic component in app, and one everything else bottleneck on
(closing note in `DESIGN.md`). Fields per row: **quantity, unit, food,
prep-note**.

- Quantity accept fractions and ranges as typed; empty is legal ("to taste").
- Unit is picker over known units plus piece/count.
- Food is **food picker** (§5.2), show what parser matched to.
- Prep-note free text.
- Row-level state: **matched** / **unmatched food** / **no quantity**. Unmatched
  and unquantified rows are legal — must save, just be visibly flagged, and
  feed missing-data summary. Non-quantified ingredient behaviour still
  open in §4; UI must not assume resolved.

### 5.2 Food picker `[F]`

Combobox over instance food database. Search by display name (food's own
language, §7), resolve to canonical food. Must offer **create-new-food** inline — foods are
created lazily on first sighting (§6), so user correcting ingredient row is
normal creation path.

Phase 1 show name only. Nutrition, package sizes, piece weights on food
record are Phase 3 surfaces.

⚠ **Create-new is main duplicate source.** Canonical food key is in the food's
own language (§6, `TECH_DESIGN.md` T8) — not English, since USDA is dropped.
Picker cannot ask user for the key — they don't know it and shouldn't care.
See open Q10 for the unresolved half; whichever way it resolve, inline
creation must **re-run matching against the resolved canonical key before
inserting**, or it will mint duplicates of foods that already exist under that
language.

### 5.3 Tag input `[F]`

Free-text tag entry with **autocomplete against existing instance tags** (§5).
Autocomplete is only tag-hygiene mechanism in Phase 1 — tag editor (rename,
delete) is Phase 2, and tag sprawl (§5 gap) start accumulating immediately.
Normalising suggested tags against existing ones before offering them is cheap
here, worth doing now.

### 5.3.1 Tag editor `[P2]`

Phase 2 surface, surfaced here so Phase 1 leaves room. Instance-wide tag list
with usage counts. Two operations:

- **Rename** a tag. Target name **rejected if it already exists** — no
  accidental merge; user must explicitly choose which tag wins (manual migrate
  + delete, on them).
- **Delete** a tag. **Admin-only** — removes the tag from every recipe in the
  shared library, affecting all users. No undo beyond restore-from-backup;
  confirm dialog names the count of recipes that lose the tag.

Smart collections keyed by tag id follow renames automatically; delete leaves
them matching nothing (caller responsible for filtering out empty matches).

---

## 6. Recipe detail `[F]`

Read surface. Also cook-from surface — must survive being read on
phone propped in kitchen.

Layout responsibilities:
- Header: title, main image, imported-by attribution, **draft badge** if
  unreviewed, source-type badge.
- **Ingredient list — invariant column rendering** (§7 decided): quantity /
  unit / food in dictionary form / prep-note as columns. Never inflected into
  running text. This is rendering contract; design system's table or
  definition-list primitive should express it.
- Steps, ordered.
- Notes.
- Tags.
- Additional images gallery.
- **Source panel** — view original (reader-view text, or stored image), with
  original URL where one exists. Provenance immutable, always reachable.

Actions in Phase 1: **Edit**, **Add to collection**, **Delete**.

Absent by phase: serving scaler and nutrition block (Phase 3), archive and
"I made this" (Phase 2).

⚠ **Comments have no phase.** §2 and §4 make comments part of recipe model,
§10 require moderation tools for them, but §12 never place them in a
phase. Either they belong in Phase 1 recipe detail or should be stated as
deferred — currently simply unplaced. Recommend **deferring to Phase 2**
and saying so in `DESIGN.md`; shared library with no search is not yet a
social surface.

---

## 7. Collections `[F]`

- **Collection list** — user's own collections (per-user, §11).
- **Collection detail** — recipe grid, same card as library, plus remove.
- **Add-to-collection picker** — invoked from recipe detail; create-inline.

⚠ **Smart collections not buildable in Phase 1.** §2 decide both smart
(tag/filter rule) and manual collections, but smart collections need filter
vocabulary that arrive with Phase 2 faceting. **Phase 1 ship manual
collections only**; smart-collection rule builder is Phase 2 screen.

---

## 8. Capture entry points (outside the app shell) `[P1]`

### 8.1 Browser extension `[P1]`

Minimal popup: current page title/URL, **Translate to «primary language»**
checkbox (default on, sticky), **Save to Breadcrumb**, result state (queued /
failed / not-logged-in). No editing, no preview. Everything else happen in app.

### 8.2 PWA share target `[P1]`

Registered OS share destination. Receive URL, image or text, apply the user's
sticky translate setting, show same acknowledgement as §1.3, return
immediately. Must handle multi-image shares (photographing two-page recipe) or
explicitly reject them.

### 8.3 PWA install prompt `[F]`

Share target only exist once installed, so installation is functional, not
cosmetic. Need discoverable prompt — library empty state (§2) is
natural home.

---

## 9. Admin and instance data

Small but non-zero (§10). Not all of it admin-gated — §9.3 is reachable by every
user, and says why.

### 9.1 User management `[F]`

Create, disable users (required if registration is admin-driven, §1.2).
Admin-only. Moderation tools wait for comments to exist.

### 9.2 Instance language settings `[F]`

Enabled-languages list: UI language choices and translate-at-import target (§3,
§7). Drives nothing food-side — display names live in each food's own language.
Admin-only.

### 9.3 Food database `[F]`

The food table is **instance-wide, shared, and populated without anyone asking
for it**: every import that resolves an ingredient to an unseen food inserts a
row (§6 lazy creation, `TECH_DESIGN.md` T8). Import 40 recipes and the instance
has a few hundred foods nobody reviewed. Today the only food surface is the
picker (§5.2), which can create and never inspect — so the set grows and cannot
be corrected.

That is worse than the tag-sprawl gap (§5.3), which at least gets rename/merge
in Phase 2. Tags are labels; **a wrong food carries nutrition**, so one bad row
silently corrupts macros in every recipe referencing it (§6).

Failure modes with no current surface:

- **Near-duplicate foods.** `twaróg` / `twarożek` land as two rows with two
  separate OFF fetches and two macro sets. Cross-language `twaróg` /
  `cottage cheese` are **expected, not duplicates** (`DESIGN.md` §7 — distinct
  canonical keys per language); merge is for same-language near-dupes only.
- **Wrong canonical key.** Key is LLM-supplied (in the food's own language)
  and drives enrichment lookup. Nothing displays it, so a mislookup is
  undetectable from the app.
- **Wrong display name.** Also LLM-generated and rendered on every recipe
  detail (§6 invariant columns). Uncorrectable.
- **`partial` / `missing` foods unreachable.** §1.4 suppress the fill-in
  notification until Phase 3 — correct — but with no list there is then no way to
  ask *which* foods need data, and the Phase 3 fill-in form has no entry point.
- **Piece and package weights have no author.** Nothing generates them; serving
  scaling and shopping-list snapping depend on them.

Surface by phase:

| Phase | Food database gains |
|---|---|
| **1** | List: canonical key, language, display name, usage count, data state. Filter by state and by "unused". Edit display name. **Merge two foods.** |
| **2** | Merge *suggestions* from food-embedding similarity — surfaced, never automatic |
| **3** | Nutrition and measures editor (the deferred fill-in form, §0), coverage view |

**Merge belongs in Phase 1**, unintuitive as that is next to tag merge sitting in
Phase 2. A food is ~5 fields and one foreign key to repoint
(`ingredient_lines.food_id`); doing it before nutrition exists is nearly free.
After Phase 3, merge must also reconcile nutrition, measures and coverage. Food
merge stays in-scope; recipe merge is **not a feature** (§5 — duplicate URLs get
a notice, never a merge or refresh).

Permissions: display-name edits by any user, **merge and delete admin-only**.
Foods are shared instance-wide, so blast radius is wider than tags or
collections — but gating routine name fixes behind an admin would make the
correction path so slow nobody uses it.

Phase 1 states: populated, empty (fresh instance, before first import),
filtered-empty.

---

## 10. Shared components

Extracted so built once:

| Component | Used by |
|---|---|
| Recipe card | Library, collection detail |
| Recipe grid (paginated/virtualised) | Library, collection detail |
| Ingredient row editor | Recipe editor, review screen |
| Ingredient display list (invariant columns) | Recipe detail |
| Food picker | Ingredient row editor, food merge dialog (§9.3) |
| Food row (key, names, state, usage count) | Food database list |
| Tag input | Recipe editor, review screen |
| Task status chip | Import inbox, notification inbox |
| Draft badge | Recipe card, recipe detail, review screen |
| Image dropzone / camera capture | Add recipe, recipe editor |
| Media viewer (zoom/pan) | Review source pane, recipe detail gallery |
| Empty state | Library, collections, both inboxes |
| Destructive-confirm dialog | Discard import, delete recipe |
| Toast | Capture acknowledgement, save confirmations |

---

## 11. The one flow that must work end to end

1. User share URL or photo from phone (§8.2) or desktop (§8.1).
2. Immediate acknowledgement; sharing app not blocked (§3, decided).
3. Background pipeline run; recipe land as **draft** (§3 steps 1–5).
4. Notification fire (§1.4); draft appear in **import inbox** (§3).
5. User open **review** (§4) at their convenience — possibly days later,
   possibly in batch of fifteen.
6. Save as reviewed. Recipe appear in **library** (§2).
7. Later, user open **recipe detail** (§6) and cook from it.

Everything else in this doc support that line. If Phase 1 screen not
on it, it is Foundation CRUD or it can wait.

---

## 12. Open questions this document raises

1. **Registration policy** (§1.2) — open signup, invite, or admin-created.
   Change auth surface. Recommend admin-created.
2. **Minimal title filter in Phase 1 library** (§2) — recommended; currently all
   search sit in Phase 2 and grid fills before it arrive.
3. **Comments have no phase** (§6) — recommend explicitly deferring to Phase 2
   in `DESIGN.md` §12.
4. **Smart collections** (§7) — recommend explicitly deferring rule builder
   to Phase 2; Phase 1 ship manual only.
5. **Food fill-in notification** (§1.4) — recommend suppressing until Phase 3
   give it consumer.
6. **Review screen on phone** (§4) — two-pane layout need stacked mobile
   arrangement; capture originate on phone, so not edge case.
7. **Concurrent-edit feedback** (§5) — last-write-wins decided, but whether
   editor warns on stale save is not.
8. **Multi-image share** (§8.2) — support or explicitly reject.
10. **Canonical key on inline food creation** (§5.2) — user typing `twarożek`
    cannot supply the canonical key (in their own language) enrichment needs.
    Either the picker makes a
    **synchronous LLM call** (user waits ~1s mid-edit, food correct on insert) or
    it **inserts immediately and canonicalises in a job** (picker stays instant,
    food is `partial` meanwhile). Async carries a sharp edge: if the job
    canonicalises to a key that already exists, the system mints a duplicate
    seconds after a deliberate user action — the worst moment to do it. Whichever
    is chosen, canonicalisation must re-check for key collision and merge rather
    than insert. Blocks nothing in Foundation, blocks the food database's
    usefulness (§9.3).
11. **Where the food database lives** (§9.3) — primary nav alongside Library /
    Import inbox / Collections (§1.1), or tucked into settings. Nav placement
    says it is a routine surface; settings says it is repair-only. Leaning
    settings for Phase 1, nav from Phase 3 when foods carry nutrition users
    actually read.