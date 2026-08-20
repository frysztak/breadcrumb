// Ingredient -> food matching cascade (TECH_DESIGN T8, DESIGN §4/§6) — the
// highest-risk component in the system. Deterministic first, LLM last:
//
//   1. normalise (lowercase, unaccent, strip prep words)
//   2. exact / alias lookup, scoped to the recipe's language
//   3. pg_trgm similarity over display_name / canonical_key / aliases
//   4. cosine over foods.embedding (SKIPPED when no embedding provider)
//   5. LLM disambiguation ONLY when candidates are close; picks an existing
//      candidate or answers "new food" (cheap model, structured output)
//   6. lazy create when the LLM says the food is new
//
// Hard rules (what keeps the data trustworthy):
//   - Below threshold and unresolved => foodId NULL, match_state 'unmatched'.
//     NEVER guess. "Silent wrong matches corrupt every macro downstream; an
//     empty cell is recoverable, a wrong cell is not."
//   - No confidence scores are exposed in the product; coverage comes from
//     match_state + nutrition availability.
//   - `via` is logged, not shown — it is how the eval set (T13) attributes
//     regressions.
//   - The pipeline (2dn.20) runs the cascade per IMPORT through
//     matchFoodsBatched: steps 1-4 for every line, then ONE batched LLM call
//     for the ambiguous remainder — never 15 sequential model calls.
import {
  and,
  desc,
  eq,
  isNotNull,
  ne,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";

import { callStructured } from "../../ai/structured.js";
import { embed } from "../../ai/embeddings.js";
import type { AiProvider } from "../../ai/provider.js";
import { config } from "../../config.js";
import * as schema from "../../db/schema/index.js";
import { foodAliases, foods } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import {
  isUuidLikeFoodKey,
  normalise,
  normaliseCanonicalKey,
  preservesFoodModifiers,
} from "./normalise.js";

// Tuned by the eval set (T13), not by vibes. Raise/lower with data.
const TRIGRAM_ACCEPT_SIMILARITY = 0.85; // accept immediately above this
const VECTOR_ACCEPT_SIMILARITY = 0.8; // cosine similarity
// Keep weak one-word overlaps out of the LLM boundary. After canonical keys
// retain modifiers, "papryka wędzona" vs "papryki ostrej" scores 0.375;
// treating that as a candidate invites a wrong automatic match.
const LLM_FLOOR_SIMILARITY = 0.4; // below this, candidates are not "close"
const MAX_CANDIDATES = 5;

export type MatchVia =
  "exact" | "alias" | "trigram" | "vector" | "llm" | "created" | "none";

export interface MatchResult {
  foodId: string | null;
  matchState: "matched" | "unmatched";
  via: MatchVia;
}

// Instrumentation: outcome counters per via, exposed to the eval harness
// (T13), which must score matching WITH and WITHOUT embeddings so the T7.2
// degradation is a number, not a vibe.
export const matchCounters: Record<MatchVia, number> = {
  exact: 0,
  alias: 0,
  trigram: 0,
  vector: 0,
  llm: 0,
  created: 0,
  none: 0,
};

export function resetMatchCounters(): void {
  for (const via of Object.keys(matchCounters) as MatchVia[]) {
    matchCounters[via] = 0;
  }
}

type MatchTx = Pick<NodePgDatabase<typeof schema>, "select" | "insert">;

export interface MatchFoodOptions {
  /** The parsed food string (quantity/unit already removed by the parser). */
  rawFoodString: string;
  /** Recipe's NOW-CURRENT language (post translate-or-keep); null = undetected. */
  recipeLanguage: string | null;
  /** Short recipe context (title + tags so far) for the LLM step. */
  recipeContext?: string;
  /** Drizzle handle or transaction — writes stay inside the caller's tx. */
  tx: MatchTx;
  /** Row to ignore while matching (food_canonicalise re-checks itself
   * against the DB — its own provisional key would otherwise shadow real
   * alias/fuzzy hits, breadcrumb-raz.21). */
  excludeFoodId?: string;
  userId?: string;
  jobId?: string;
  /** LLM test seam (recorded fixtures). */
  provider?: AiProvider;
  /** Embedding test seam. Defaults to the AI gateway's embed(). */
  embedInput?: (text: string) => Promise<number[][] | null>;
  /** Default: EMBEDDING_MODEL configured (T7.2). Tests flip this. */
  embeddingsEnabled?: boolean;
}

// The fields every cascade step actually consumes. Projecting the full foods
// row (incl. the 1024-dim embedding column) on every ingredient match is
// wasted transfer/parse — this is the hottest path in the system.
type FoodLite = Pick<
  typeof foods.$inferSelect,
  "id" | "displayName" | "language"
>;

export interface Candidate {
  food: FoodLite;
  sim: number;
}

type LangScope = SQL | undefined;

export async function matchFood(opts: MatchFoodOptions): Promise<MatchResult> {
  const norm = normalise(opts.rawFoodString, opts.recipeLanguage);
  if (norm === "") return unmatched("none");

  // Steps 1-4 only. The LLM step runs only when candidates are close AND
  // deterministic layers did not accept — "an empty cell is recoverable".
  const det = await matchFoodDeterministic(opts);
  if (det.foodId !== null) {
    // foodId non-null implies via is a matched layer (never "none").
    return mergedResult(
      det.foodId,
      det.via as "exact" | "alias" | "trigram" | "vector",
    );
  }
  if (det.candidates.length === 0) return unmatched("none");

  // --- 5. LLM disambiguation (only when candidates are close) ---------------
  const llm = await disambiguate(opts.tx, opts, det.candidates);
  if (llm !== null) return llm;
  return unmatched("none");
}

/** The deterministic half of the cascade (steps 1-4): exact/alias, trigram,
 * vector. No LLM, no counters (those belong to the full pipeline path).
 *
 * Exported for foods.create (breadcrumb-raz.21, T15.5): inline creation runs
 * ONLY these layers inside the request — alias, trigram and vector catches
 * the overwhelming majority of "the user corrects a bad match" cases, so the
 * LLM is rarely reached and the picker stays instant. When they miss, the
 * caller inserts a provisional row and enqueues food_canonicalise. */
export async function matchFoodDeterministic(
  opts: MatchFoodOptions,
): Promise<DeterministicMatchResult> {
  const { rawFoodString, recipeLanguage } = opts;
  const tx = opts.tx;
  const norm = normalise(rawFoodString, recipeLanguage);
  if (norm === "") return { foodId: null, via: "none", candidates: [] };

  // The language scope is a SQL WHERE, NOT a property of the model: an
  // unfiltered multilingual embedding model WILL return cross-language
  // neighbours (onion ~ cebula, distinct foods — DESIGN §7).
  const langScope: LangScope =
    recipeLanguage === null ? undefined : eq(foods.language, recipeLanguage);

  // --- 2. exact / alias (scoped) -------------------------------------------
  const exact = await findExact(tx, norm, langScope, opts.excludeFoodId);
  if (exact !== null) {
    return { foodId: exact.food.id, via: exact.via, candidates: [] };
  }

  // --- 3. trigram (scoped) --------------------------------------------------
  const trigram = await findSimilar(tx, norm, langScope, opts.excludeFoodId);
  if (trigram.length > 0 && trigram[0]!.sim >= TRIGRAM_ACCEPT_SIMILARITY) {
    return { foodId: trigram[0]!.food.id, via: "trigram", candidates: [] };
  }

  // --- 4. vector (scoped; skipped entirely when no embedding provider) -----
  const embeddingsOn =
    opts.embeddingsEnabled ?? config.EMBEDDING_MODEL !== undefined;
  let vector: Candidate[] = [];
  if (embeddingsOn) {
    vector = await findVector(tx, norm, langScope, opts);
    if (vector.length > 0 && vector[0]!.sim >= VECTOR_ACCEPT_SIMILARITY) {
      return { foodId: vector[0]!.food.id, via: "vector", candidates: [] };
    }
  }

  // Near-but-unaccepted candidates, for the caller's LLM step.
  return {
    foodId: null,
    via: "none",
    candidates: mergeCandidates(trigram, vector),
  };
}

export interface DeterministicMatchResult {
  /** Non-null when a deterministic layer accepted the food. */
  foodId: string | null;
  via: "exact" | "alias" | "trigram" | "vector" | "none";
  /** Near candidates (trigram + vector, deduped) for the LLM step. */
  candidates: Candidate[];
}

function unmatched(via: MatchVia): MatchResult {
  matchCounters[via] += 1;
  return { foodId: null, matchState: "unmatched", via };
}

function mergedResult(
  foodId: string,
  via: "exact" | "alias" | "trigram" | "vector" | "llm" | "created",
): MatchResult {
  matchCounters[via] += 1;
  return { foodId, matchState: "matched", via };
}

async function findExact(
  tx: MatchTx,
  norm: string,
  langScope: LangScope,
  excludeFoodId?: string,
): Promise<{ food: FoodLite; via: "exact" | "alias" } | null> {
  const byName = await tx
    .select({
      id: foods.id,
      displayName: foods.displayName,
      language: foods.language,
    })
    .from(foods)
    .where(
      and(
        langScope,
        excludeFoodId === undefined ? undefined : ne(foods.id, excludeFoodId),
        or(
          eq(foods.canonicalKey, norm),
          // SQL mirror of normalise()'s accent/punctuation/whitespace steps
          // (prep-word stripping is per-language and handled by canonical_key
          // on insert, so display names containing prep words are matched via
          // their canonical key). [:alnum:] is safe here because unaccent ran
          // first — only ASCII letters/digits remain.
          sql`${normed(foods.displayName)} = ${norm}`,
        ),
      ),
    )
    .limit(1);
  if (byName[0] !== undefined) return { food: byName[0], via: "exact" };

  const byAlias = await tx
    .select({
      food: {
        id: foods.id,
        displayName: foods.displayName,
        language: foods.language,
      },
    })
    .from(foodAliases)
    .innerJoin(foods, eq(foodAliases.foodId, foods.id))
    .where(
      and(
        langScope,
        excludeFoodId === undefined ? undefined : ne(foods.id, excludeFoodId),
        sql`${normed(foodAliases.name)} = ${norm}`,
      ),
    )
    .limit(1);
  if (byAlias[0] === undefined) return null;
  return { food: byAlias[0].food, via: "alias" };
}

/** SQL-side normalise(): unaccent + lowercase + punctuation->space + collapse
 * whitespace, mirroring normalise() in src/domain/foods/normalise.ts. */
function normed(col: SQLWrapper) {
  return sql`btrim(
    regexp_replace(
      regexp_replace(immutable_unaccent(lower(${col})), '[^[:alnum:]]', ' ', 'g'),
      '[[:space:]]+', ' ', 'g'
    )
  )`;
}

function similarityExpr(norm: string) {
  // word_similarity(display, query): how well the query fits a continuous
  // window of the stored name (the direction fuzzy matching needs). This is
  // the operator pg_trgm's `%` uses; plain similarity() rarely clears the
  // accept threshold on real strings, which would make step 3 dead code.
  return sql<number>`greatest(
    word_similarity(${foods.displayName}, ${norm}),
    word_similarity(${foods.canonicalKey}, ${norm}),
    coalesce(
      (select max(word_similarity(${foodAliases.name}, ${norm}))
       from ${foodAliases} where ${foodAliases.foodId} = ${foods.id}),
      0
    )
  )`;
}

async function findSimilar(
  tx: MatchTx,
  norm: string,
  langScope: LangScope,
  excludeFoodId?: string,
): Promise<Candidate[]> {
  const sim = similarityExpr(norm);
  const rows = await tx
    .select({
      food: {
        id: foods.id,
        displayName: foods.displayName,
        language: foods.language,
      },
      sim,
    })
    .from(foods)
    .where(
      and(
        langScope,
        excludeFoodId === undefined ? undefined : ne(foods.id, excludeFoodId),
        sql`${sim} >= ${LLM_FLOOR_SIMILARITY}`,
      ),
    )
    .orderBy(desc(sim))
    .limit(MAX_CANDIDATES);
  return rows.map((r) => ({ food: r.food, sim: r.sim }));
}

async function findVector(
  tx: MatchTx,
  norm: string,
  langScope: LangScope,
  opts: MatchFoodOptions,
): Promise<Candidate[]> {
  const embedInput = opts.embedInput ?? defaultEmbed(opts);
  // embed() throws on budget-exceeded and can throw on provider/network
  // errors. The vector step is an optimisation — degrade to trigram/LLM
  // rather than crash the whole match ("an empty cell is recoverable").
  let inputVec: number[] | undefined;
  try {
    [inputVec] = (await embedInput(norm)) ?? [];
  } catch {
    return [];
  }
  if (inputVec === undefined) return []; // embedding failed -> degrade, not crash
  const vec = `[${inputVec.join(",")}]`;

  const dist = sql<number>`${foods.embedding} <=> ${vec}::halfvec`;
  const rows = await tx
    .select({
      food: {
        id: foods.id,
        displayName: foods.displayName,
        language: foods.language,
      },
      dist,
    })
    .from(foods)
    .where(
      and(
        langScope,
        opts.excludeFoodId === undefined
          ? undefined
          : ne(foods.id, opts.excludeFoodId),
        isNotNull(foods.embedding),
      ),
    )
    .orderBy(dist)
    .limit(MAX_CANDIDATES);
  return rows.map((r) => ({ food: r.food, sim: 1 - r.dist }));
}

function defaultEmbed(opts: MatchFoodOptions) {
  return (text: string) =>
    embed([text], {
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
}

/** Union of trigram + vector candidates, deduped by food id, best sim kept. */
function mergeCandidates(a: Candidate[], b: Candidate[]): Candidate[] {
  const byId = new Map<string, Candidate>();
  for (const c of [...a, ...b]) {
    const prev = byId.get(c.food.id);
    if (prev === undefined || c.sim > prev.sim) byId.set(c.food.id, c);
  }
  return [...byId.values()]
    .sort((x, y) => y.sim - x.sim)
    .slice(0, MAX_CANDIDATES);
}

// ---------------------------------------------------------------------------
// Step 5 — LLM disambiguation (cheap model, structured output via the gateway)
// ---------------------------------------------------------------------------

/** One LLM decision — shared by the single-line path and the batched
 * pipeline path (2dn.20). */
const FoodDecisionSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("existing"),
    // Candidate positions are an opaque boundary handle. Database UUIDs are
    // intentionally never shown to the model or accepted from it.
    candidateIndex: z.number().int().min(1),
  }),
  z.object({
    decision: z.literal("new_food"),
    displayName: z.string().min(1).max(120),
    // UUIDs are rejected after parsing, rather than encoded as a regex in
    // the provider schema: some OpenAI-compatible providers reject regex
    // lookaheads in json_schema response formats.
    canonicalKey: z.string().min(1).max(120),
    // Required only when the recipe language is undetected (checked below).
    // Constrained to the same format config.ts enforces for language codes;
    // a model returning 'EN' or 'pl-PL' is rejected, not stored verbatim.
    language: z
      .string()
      .regex(
        /^[a-z]{2}$/,
        "language must be an ISO 639-1 code (two lowercase letters)",
      )
      .optional(),
  }),
]);
type FoodDecision = z.infer<typeof FoodDecisionSchema>;
type NewFoodDecision = Extract<FoodDecision, { decision: "new_food" }>;

/** Step 5 "existing": the model may only pick from the candidate list it was
 * shown — an out-of-range position is a wrong match by construction, so it
 * is rejected and the caller records unmatched ("an empty cell is recoverable").
 * Shared by the single-line and batched paths. */
function applyExistingDecision(
  candidates: Candidate[],
  candidateIndex: number,
): MatchResult | null {
  const picked = candidates[candidateIndex - 1];
  if (picked === undefined) return null;
  return mergedResult(picked.food.id, "llm");
}

/** Step 6 — lazy create, shared by both paths. Language = the recipe's
 * now-current language; when it is undetected, the LLM must supply one — a
 * missing language is a guess, so it stays unmatched. Returns null when the
 * food cannot be created; the caller records unmatched, never a guess. */
async function lazyCreateFood(
  tx: MatchTx,
  opts: { recipeLanguage: string | null },
  decision: NewFoodDecision,
): Promise<MatchResult | null> {
  const language = opts.recipeLanguage ?? decision.language;
  if (language === undefined) return null;

  const canonicalKey = normaliseCanonicalKey(decision.canonicalKey, language);
  if (
    canonicalKey === "" ||
    isUuidLikeFoodKey(decision.canonicalKey) ||
    isUuidLikeFoodKey(canonicalKey) ||
    !preservesFoodModifiers(decision.displayName, canonicalKey, language)
  ) {
    return null;
  }

  const [created] = await tx
    .insert(foods)
    .values({
      canonicalKey,
      language,
      displayName: decision.displayName.trim(),
    })
    .onConflictDoNothing({
      target: [foods.canonicalKey, foods.language],
    })
    .returning({ id: foods.id });
  if (created !== undefined) {
    // TODO(raz.12): enqueue food_enrichment (background fetch + LLM localised
    // display names) once the jobs layer lands; the cascade creates the row,
    // enrichment fills data_state.
    return mergedResult(created.id, "created");
  }

  // Another line, import, or picker request already owns this canonical key.
  // Reuse it instead of turning a deterministic unique-key collision into a
  // retryable job failure. This also handles duplicate new_food decisions in
  // one batch: the first insert is visible to this transaction's re-select.
  const [existing] = await tx
    .select({ id: foods.id })
    .from(foods)
    .where(
      and(eq(foods.canonicalKey, canonicalKey), eq(foods.language, language)),
    )
    .limit(1);
  return existing === undefined ? null : mergedResult(existing.id, "llm");
}

async function disambiguate(
  tx: MatchTx,
  opts: MatchFoodOptions,
  candidates: Candidate[],
): Promise<MatchResult | null> {
  const { disambiguationSystemPrompt } =
    await import("../../ai/prompts/cheap.js");
  const candidateLines = candidates
    .map(
      (c, i) =>
        `${i + 1}. display="${c.food.displayName}" language=${c.food.language}`,
    )
    .join("\n");
  const user =
    `Ingredient: "${opts.rawFoodString}"\n` +
    `Recipe context: ${opts.recipeContext ?? "(none)"}\n` +
    `Candidate foods in the database:\n${candidateLines}`;

  let decision: FoodDecision;
  try {
    decision = await callStructured({
      task: "cheap",
      schema: FoodDecisionSchema,
      system: disambiguationSystemPrompt(),
      user,
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
  } catch (err) {
    // A permanent validation failure means the model could not produce a
    // usable decision. Never guess: fall back to unmatched (an empty cell is
    // recoverable; a wrong one is not). Other errors (network, budget)
    // propagate to the job layer.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      return null;
    }
    throw err;
  }

  if (decision.decision === "existing") {
    return applyExistingDecision(candidates, decision.candidateIndex);
  }
  return lazyCreateFood(tx, opts, decision);
}

// ---------------------------------------------------------------------------
// Batched pipeline path (breadcrumb-2dn.20) — steps 1-6 for MANY lines, with
// exactly ONE LLM disambiguation call for the ambiguous remainder
// ---------------------------------------------------------------------------

/** One ingredient line for the pipeline's batched path (2dn.20). */
export interface BatchedMatchItem {
  /** Caller-side key (the ingredient line id) — echoed back in the result. */
  key: string;
  /** The parsed food string (quantity/unit already removed by the parser). */
  rawFoodString: string;
}

export interface BatchedMatchResult {
  key: string;
  result: MatchResult;
  /** Top suggestion candidates for the review screen (2dn.22): the same
   * near candidates the LLM disambiguation step saw, capped at 3, when the
   * line stayed unmatched. Null for matched lines and for lines that never
   * entered the cascade. */
  candidateFoodIds: string[] | null;
  /** LLM-generated canonical food names for lines with ZERO near candidates
   * (breadcrumb-81n): click-to-create chips pre-filled for foods.create, up
   * to 3, in the recipe's language. Null when the line had near candidates
   * or matched; [] when the model produced nothing usable. */
  candidateFoodNames: string[] | null;
}

export interface MatchFoodsBatchedOptions {
  /** The recipe's NOW-CURRENT language (post translate-or-keep); null = undetected. */
  recipeLanguage: string | null;
  /** Short recipe context (title + tags so far) for the LLM step. */
  recipeContext?: string;
  /** Drizzle handle or transaction — reads AND writes (lazy creates) stay on
   * the caller's handle, same contract as matchFood. */
  tx: MatchTx;
  userId?: string;
  jobId?: string;
  /** LLM test seam (recorded fixtures). */
  provider?: AiProvider;
  /** Embedding test seam. Defaults to the AI gateway's embed(). */
  embedInput?: (text: string) => Promise<number[][] | null>;
  /** Default: EMBEDDING_MODEL configured (T7.2). Tests flip this. */
  embeddingsEnabled?: boolean;
}

/**
 * The pipeline path (2dn.20 + breadcrumb-81n) for one import: deterministic
 * layers (steps 1-4) run for EVERY line first, then ONE batched LLM call
 * covers the whole unmatched remainder — disambiguation for lines with near
 * candidates AND canonical-name suggestions for lines with zero candidates —
 * so an import with 15 unmatched ingredients makes exactly one model call,
 * not 15 sequential ones.
 *
 * Lines the deterministic layers accepted return directly (via
 * exact/alias/trigram/vector) and never see the LLM. The LLM call runs
 * inside the caller's transaction, so the candidates were read on the same
 * snapshot the lazy creates commit on.
 */
export async function matchFoodsBatched(
  items: BatchedMatchItem[],
  opts: MatchFoodsBatchedOptions,
): Promise<BatchedMatchResult[]> {
  const phase1: Array<BatchedMatchResult | AmbiguousLine | SuggestionLine> = [];
  // The deterministic half runs SEQUENTIALLY: the caller's tx is ONE
  // node-pg client, so a Promise.all here never ran queries in parallel —
  // it only made node-pg queue overlapping calls on that client, the pg@8
  // deprecation (removed in pg@9). The batching guarantee of this function
  // is the ONE LLM call in phase 2, which is unchanged.
  for (const item of items) {
    const det = await matchFoodDeterministic({
      tx: opts.tx,
      rawFoodString: item.rawFoodString,
      recipeLanguage: opts.recipeLanguage,
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
      embedInput: opts.embedInput,
      embeddingsEnabled: opts.embeddingsEnabled,
    });
    if (det.foodId !== null) {
      phase1.push({
        key: item.key,
        result: mergedResult(
          det.foodId,
          det.via as "exact" | "alias" | "trigram" | "vector",
        ),
        candidateFoodIds: null,
        candidateFoodNames: null,
      });
      continue;
    }
    // No near candidates: nothing to adjudicate — the line enters the
    // batch for NAME SUGGESTIONS only (breadcrumb-81n): the model proposes
    // canonical names, the human decides (never auto-attach/auto-create).
    if (det.candidates.length === 0) {
      phase1.push({ key: item.key, rawFoodString: item.rawFoodString });
      continue;
    }
    phase1.push({
      key: item.key,
      rawFoodString: item.rawFoodString,
      candidates: det.candidates,
    });
  }

  const resolved = phase1.filter(
    (entry): entry is BatchedMatchResult => "result" in entry,
  );
  const ambiguous = phase1.filter(
    (entry): entry is AmbiguousLine => "candidates" in entry,
  );
  const suggestions = phase1.filter(
    (entry): entry is SuggestionLine =>
      !("result" in entry) && !("candidates" in entry),
  );
  if (ambiguous.length === 0 && suggestions.length === 0) return resolved;
  return [...resolved, ...(await resolveBatch(ambiguous, suggestions, opts))];
}

interface AmbiguousLine {
  key: string;
  rawFoodString: string;
  candidates: Candidate[];
}

interface SuggestionLine {
  key: string;
  rawFoodString: string;
}

/** One decision per line in the batch — ambiguous lines answer
 * existing/new_food, zero-candidate lines answer "suggest" with canonical
 * names. OBJECT root — providers reject a root array (2dn.6 review #1) —
 * and the count is part of the SCHEMA, so a line the model skips fails
 * validation and the repair retry feeds the error back (same batch contract
 * as parse_ingredients). */
const SuggestDecisionSchema = z.object({
  decision: z.literal("suggest"),
  /** Canonical display names in the recipe's language (nominative, singular)
   * that could be this food — click-to-create chips, up to 3. */
  names: z.array(z.string().trim().min(1).max(120)).min(1).max(3),
});

function batchedDecisionsSchema(count: number) {
  return z.object({
    decisions: z
      .array(
        z.object({
          /** The ingredient's number in the prompt, 1-based. */
          line: z.number().int().min(1),
          decision: z.union([FoodDecisionSchema, SuggestDecisionSchema]),
        }),
      )
      .length(count),
  });
}
type BatchedDecisions = z.infer<ReturnType<typeof batchedDecisionsSchema>>;
type BatchDecision = BatchedDecisions["decisions"][number]["decision"];

async function resolveBatch(
  ambiguous: AmbiguousLine[],
  suggestions: SuggestionLine[],
  opts: MatchFoodsBatchedOptions,
): Promise<BatchedMatchResult[]> {
  const { disambiguationSystemPrompt } =
    await import("../../ai/prompts/cheap.js");
  // One numbering across BOTH sections: ambiguous lines 1..A, then
  // zero-candidate lines A+1..A+S.
  const ambiguousSections = ambiguous
    .map(
      (line, i) =>
        `Ingredient ${i + 1}: "${line.rawFoodString}"\n` +
        `Candidate foods in the database:\n` +
        line.candidates
          .map(
            (c, j) =>
              `  ${j + 1}. display="${c.food.displayName}" language=${c.food.language}`,
          )
          .join("\n"),
    )
    .join("\n\n");
  const suggestionSections = suggestions
    .map(
      (line, i) =>
        `Ingredient ${ambiguous.length + i + 1}: "${line.rawFoodString}"\n` +
        `No candidate foods in the database. Propose what this food is, as up to 3 canonical display names.`,
    )
    .join("\n\n");

  const user =
    `Recipe context: ${opts.recipeContext ?? "(none)"}\n\n` +
    `Recipe language: ${opts.recipeLanguage ?? "(undetected)"}\n\n` +
    (ambiguousSections !== ""
      ? `DISAMBIGUATE (pick an existing candidate or answer new_food):\n${ambiguousSections}\n\n`
      : "") +
    (suggestionSections !== ""
      ? `SUGGEST NAMES (ingredients ${ambiguous.length + 1}..${ambiguous.length + suggestions.length} have no candidates — answer "suggest" with canonical names in the recipe's language):\n${suggestionSections}\n\n`
      : "") +
    `Return exactly ${ambiguous.length + suggestions.length} decisions, one per ingredient — "line" is the ingredient's number above (1-based).`;

  let decisions: BatchedDecisions;
  try {
    decisions = await callStructured({
      task: "cheap",
      schema: batchedDecisionsSchema(ambiguous.length + suggestions.length),
      system: disambiguationSystemPrompt(),
      user,
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
  } catch (err) {
    // A permanent validation failure means the model could not produce a
    // usable decision set. Never guess: every line stays unmatched — the
    // ambiguous ones keep their near candidates as chips, the suggestion
    // lines fall back to the create-with-foodText button. Other errors
    // (network, budget) propagate to the job layer.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      return [
        ...ambiguous.map((line) => ({
          key: line.key,
          result: unmatched("none"),
          candidateFoodIds: suggestionFoodIds(line.candidates),
          candidateFoodNames: null,
        })),
        ...suggestions.map((line) => ({
          key: line.key,
          result: unmatched("none"),
          candidateFoodIds: [],
          candidateFoodNames: [],
        })),
      ];
    }
    throw err;
  }

  // First decision wins for a duplicated line; a line the model skipped or
  // pointed out of range stays unmatched — never a guess.
  const byLine = new Map<number, BatchDecision>();
  for (const entry of decisions.decisions) {
    if (!byLine.has(entry.line)) byLine.set(entry.line, entry.decision);
  }

  const results: BatchedMatchResult[] = [];
  for (const [index, line] of ambiguous.entries()) {
    const decision = byLine.get(index + 1);
    // A "suggest" decision on an ambiguous line is a kind mismatch — the
    // line keeps its near candidates as chips instead.
    const result =
      decision === undefined || decision.decision === "suggest"
        ? null
        : decision.decision === "existing"
          ? applyExistingDecision(line.candidates, decision.candidateIndex)
          : await lazyCreateFood(opts.tx, opts, decision);
    const finalResult = result ?? unmatched("none");
    results.push({
      key: line.key,
      result: finalResult,
      // The near candidates stay available for the review screen exactly
      // when the line is still unmatched — whatever the LLM rejected (a
      // out-of-range position, a skipped line, an uncreatable new food) remains a
      // valid human suggestion.
      candidateFoodIds:
        finalResult.foodId === null ? suggestionFoodIds(line.candidates) : null,
      candidateFoodNames: null,
    });
  }
  for (const [index, line] of suggestions.entries()) {
    const decision = byLine.get(ambiguous.length + index + 1);
    // A food decision on a suggestion line is a kind mismatch: the model
    // tried to attach a food it was never shown — rejected, never a guess.
    const names =
      decision !== undefined && decision.decision === "suggest"
        ? decision.names
        : [];
    results.push({
      key: line.key,
      result: unmatched("none"),
      candidateFoodIds: [],
      candidateFoodNames: names,
    });
  }
  return results;
}

/** The review screen's click-to-attach chips (2dn.22): the top 3 near
 * candidates, ranked best-sim first — capped because the chips are one
 * glance, not a list. */
function suggestionFoodIds(candidates: Candidate[]): string[] {
  return candidates.slice(0, 3).map((c) => c.food.id);
}
