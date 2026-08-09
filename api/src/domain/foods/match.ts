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
import { normalise } from "./normalise.js";

// Tuned by the eval set (T13), not by vibes. Raise/lower with data.
const TRIGRAM_ACCEPT_SIMILARITY = 0.85; // accept immediately above this
const VECTOR_ACCEPT_SIMILARITY = 0.8; // cosine similarity
const LLM_FLOOR_SIMILARITY = 0.35; // below this, candidates are not "close"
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
  const llm = await disambiguate(opts.tx, opts, norm, det.candidates);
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

const DisambiguationSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("existing"),
    foodId: z.string().uuid(),
  }),
  z.object({
    decision: z.literal("new_food"),
    displayName: z.string().min(1).max(120),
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

async function disambiguate(
  tx: MatchTx,
  opts: MatchFoodOptions,
  norm: string,
  candidates: Candidate[],
): Promise<MatchResult | null> {
  const { disambiguationSystemPrompt } =
    await import("../../ai/prompts/cheap.js");
  const candidateLines = candidates
    .map(
      (c, i) =>
        `${i + 1}. id=${c.food.id} display="${c.food.displayName}" language=${c.food.language}`,
    )
    .join("\n");
  const user =
    `Ingredient: "${opts.rawFoodString}"\n` +
    `Recipe context: ${opts.recipeContext ?? "(none)"}\n` +
    `Candidate foods in the database:\n${candidateLines}`;

  let decision: z.infer<typeof DisambiguationSchema>;
  try {
    decision = await callStructured({
      task: "cheap",
      schema: DisambiguationSchema,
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
    // Reject hallucinated ids: the model may only pick from the candidate
    // list it was shown. Anything else is a wrong match by construction.
    const picked = candidates.find((c) => c.food.id === decision.foodId);
    if (picked === undefined) return null;
    return mergedResult(picked.food.id, "llm");
  }

  // --- 6. lazy create -------------------------------------------------------
  // Language = the recipe's now-current language. When the recipe language is
  // undetected, the LLM must supply one; a missing language is a guess, so it
  // stays unmatched.
  const language = opts.recipeLanguage ?? decision.language;
  if (language === undefined) return null;

  const canonicalKey = normalise(decision.canonicalKey, language);
  if (canonicalKey === "") return null;

  const [created] = await tx
    .insert(foods)
    .values({
      canonicalKey,
      language,
      displayName: decision.displayName.trim(),
    })
    .returning({ id: foods.id });
  if (created === undefined) return null;
  // TODO(raz.12): enqueue food_enrichment (background fetch + LLM localised
  // display names) once the jobs layer lands; the cascade creates the row,
  // enrichment fills data_state.
  return mergedResult(created.id, "created");
}
