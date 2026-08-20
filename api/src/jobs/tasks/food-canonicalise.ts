// food_canonicalise (breadcrumb-raz.21, T15.5 decision): the async fallback
// for inline food creation. foods.create runs the deterministic layers only
// (alias, trigram, vector) inside the request; when they miss it inserts a
// provisional row (data_state='partial', canonical_key = normalised display
// name) and enqueues this job. The job:
//
//   1. re-runs the deterministic layers FIRST — a food created between the
//      request and the job run must win over the LLM (T15.5: the
//      deterministic layers never skip); a hit merges into it,
//   2. LLM-canonicalises the key in the food's own language (cheap model,
//      structured output),
//   3. on collision with another same-language food: merge (T8) — repoint
//      ingredient_lines, demote the loser's names to aliases, delete it,
//   4. otherwise fixes the key and clears data_state partial -> missing when
//      no nutrition rows exist (the key was the only thing 'partial' meant
//      on an inline-created food).
//
// Idempotent: re-running on an already-canonical row is a no-op. A food with
// no cheap model configured never gets enqueued (create gates on
// config.MODEL_CHEAP) and stays 'partial' — a visible facet, not a lie.
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { canonicalKeySystemPrompt } from "../../ai/prompts/cheap.js";
import type { AiProvider } from "../../ai/provider.js";
import { callStructured } from "../../ai/structured.js";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import { foodNutrition, foods } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { matchFoodDeterministic } from "../../domain/foods/match.js";
import { mergeFood } from "../../domain/foods/merge.js";
import {
  isUuidLikeFoodKey,
  normaliseCanonicalKey,
  preservesFoodModifiers,
} from "../../domain/foods/normalise.js";
import { defineTask } from "../index.js";

const CanonicalKeySchema = z.object({
  // UUIDs are rejected after parsing; regex lookaheads in the provider schema
  // are not supported consistently by OpenAI-compatible providers.
  canonicalKey: z.string().min(1).max(120),
});

const CanonicalisePayload = z.object({
  foodId: z.string().uuid(),
  // The user who created the food inline — budget attribution for the LLM
  // call (review finding raz.21 #4): without it the spend bypasses their
  // daily budget and ai_usage.user_id is null. Optional so payloads
  // enqueued before this field existed still parse.
  userId: z.string().uuid().optional(),
});

export const foodCanonicaliseTask = defineTask({
  name: "food_canonicalise",
  schema: CanonicalisePayload,
  run: async ({ payload, jobId }) => {
    await canonicaliseFood(payload.foodId, {
      jobId,
      userId: payload.userId,
    });
  },
});

export async function canonicaliseFood(
  foodId: string,
  opts: {
    provider?: AiProvider;
    modelConfigured?: boolean;
    /** The executing graphile-worker job id — traced in ai_usage.job_id. */
    jobId?: string;
    /** The user whose inline creation enqueued this job. */
    userId?: string;
  } = {},
): Promise<void> {
  // No cheap model -> the key stays provisional (data_state 'partial'). Not
  // an error: retrying cannot conjure a model into existence.
  const modelConfigured =
    opts.modelConfigured ?? config.MODEL_CHEAP !== undefined;
  if (!modelConfigured) return;

  const [food] = await db
    .select()
    .from(foods)
    .where(eq(foods.id, foodId))
    .limit(1);
  if (food === undefined) return; // deleted while queued

  // --- 1. deterministic re-check --------------------------------------------
  // excludeFoodId: the food's own provisional key matches its display name
  // by construction — without excluding itself it would shadow real
  // alias/fuzzy hits and the merge would never fire.
  const det = await matchFoodDeterministic({
    rawFoodString: food.displayName,
    recipeLanguage: food.language,
    tx: db,
    excludeFoodId: food.id,
    userId: opts.userId,
    jobId: opts.jobId,
  });
  if (det.foodId !== null && det.foodId !== food.id) {
    await db.transaction(async (tx) => {
      await mergeFood({ loserId: food.id, winnerId: det.foodId!, tx });
    });
    return;
  }

  // --- 2. LLM canonical key (in the food's own language) --------------------
  let key: string;
  try {
    const decision = await callStructured({
      task: "cheap",
      schema: CanonicalKeySchema,
      system: canonicalKeySystemPrompt(),
      user: `Food display name: "${food.displayName}"\nFood language: ${food.language}`,
      provider: opts.provider,
      userId: opts.userId,
      jobId: opts.jobId,
    });
    key = normaliseCanonicalKey(decision.canonicalKey, food.language);
  } catch (err) {
    // The model could not produce a usable key (permanent validation
    // failure): stay 'partial', complete the job — a wrong key is worse.
    if (err instanceof AppError && err.appCode === "VALIDATION") return;
    throw err; // transient (network/429/budget) -> graphile-worker retries
  }
  if (
    key === "" ||
    isUuidLikeFoodKey(key) ||
    !preservesFoodModifiers(food.displayName, key, food.language)
  ) {
    // A UUID or a broader key would corrupt matching; leave the provisional
    // row untouched and let the human-visible partial state surface it.
    return;
  }
  if (key === food.canonicalKey) {
    // LLM confirmed the provisional key IS the canonical form — the key is
    // no longer provisional.
    await clearKeyProvisionalFlag(food.id, food.dataState);
    return;
  }

  // --- 3. collision -> merge ------------------------------------------------
  const [collision] = await db
    .select({ id: foods.id })
    .from(foods)
    .where(
      and(
        eq(foods.canonicalKey, key),
        eq(foods.language, food.language),
        ne(foods.id, food.id),
      ),
    )
    .limit(1);
  if (collision !== undefined) {
    await db.transaction(async (tx) => {
      await mergeFood({ loserId: food.id, winnerId: collision.id, tx });
    });
    return;
  }

  // --- 4. fix the key -------------------------------------------------------
  const [hasNutrition] = await db
    .select({ foodId: foodNutrition.foodId })
    .from(foodNutrition)
    .where(eq(foodNutrition.foodId, food.id))
    .limit(1);
  await db
    .update(foods)
    .set({
      canonicalKey: key,
      dataState:
        hasNutrition === undefined
          ? clearDataState(food.dataState)
          : food.dataState,
    })
    .where(eq(foods.id, food.id));
}

/** The key was the only thing 'partial' meant on an inline-created food
 * (no nutrition rows exist yet); once the key is canonical, drop to
 * 'missing' — the state that awaits enrichment. With nutrition rows the
 * state is the nutrition's business, not ours. */
function clearDataState(
  dataState: (typeof foods.$inferSelect)["dataState"],
): "partial" | "missing" | "complete" {
  return dataState === "partial" ? "missing" : dataState;
}

async function clearKeyProvisionalFlag(
  foodId: string,
  dataState: (typeof foods.$inferSelect)["dataState"],
): Promise<void> {
  const [hasNutrition] = await db
    .select({ foodId: foodNutrition.foodId })
    .from(foodNutrition)
    .where(eq(foodNutrition.foodId, foodId))
    .limit(1);
  if (hasNutrition === undefined) {
    await db
      .update(foods)
      .set({ dataState: clearDataState(dataState) })
      .where(eq(foods.id, foodId));
  }
}
