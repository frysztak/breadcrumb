// Food merge (TECH_DESIGN T8 "Merge", breadcrumb-raz.21): one transaction —
// repoint ingredient_lines, keep the target's display name, demote the
// loser's canonical key + display name to alias rows, delete the loser.
// Retaining the loser's names as aliases means future matching resolves them
// instead of re-creating the food; merging without that just invites it back.
//
// Used today by the food_canonicalise job (T15.5); foods.merge (raz.26) will
// wrap it in a procedure with a preview.
//
// Phase 3 note: once food_nutrition / food_measures carry real data, this
// must also reconcile them. Until then a loser that carries nutrition or
// measures is REFUSED — silently dropping data is worse than a failed merge
// (an inline-created partial food never has rows here, so the canonicalise
// job is unaffected in practice).
import { eq, inArray } from "drizzle-orm";

import type { Db, DbTx } from "../../db/client.js";
import {
  foodAliases,
  foodMeasures,
  foodNutrition,
  foodRedirects,
  foods,
  ingredientLines,
} from "../../db/schema/index.js";
import { AppError } from "../../errors.js";

export async function mergeFood(opts: {
  loserId: string;
  winnerId: string;
  tx: Db | DbTx;
}): Promise<void> {
  const { loserId, winnerId, tx } = opts;
  if (loserId === winnerId) {
    throw new AppError("VALIDATION", "cannot merge a food into itself");
  }

  // inArray returns rows in unspecified order — resolve by id explicitly, or
  // a swap would demote the WINNER's names and keep the loser (test caught).
  const rows = await tx
    .select()
    .from(foods)
    .where(inArray(foods.id, [loserId, winnerId]));
  const loser = rows.find((r) => r.id === loserId);
  const winner = rows.find((r) => r.id === winnerId);
  if (loser === undefined || winner === undefined) {
    throw new AppError("NOT_FOUND", "food not found");
  }
  // Same-language pairs only (T8): a cross-language merge would silently
  // remap ingredients across language boundaries (onion ~ cebula).
  if (loser.language !== winner.language) {
    throw new AppError("CONFLICT", "cross-language merge rejected");
  }

  // Defensive Phase 3 guard (see header).
  const [hasNutrition] = await tx
    .select({ foodId: foodNutrition.foodId })
    .from(foodNutrition)
    .where(eq(foodNutrition.foodId, loserId))
    .limit(1);
  const [hasMeasure] = await tx
    .select({ id: foodMeasures.id })
    .from(foodMeasures)
    .where(eq(foodMeasures.foodId, loserId))
    .limit(1);
  if (hasNutrition !== undefined || hasMeasure !== undefined) {
    throw new AppError(
      "CONFLICT",
      "cannot merge a food that has nutrition or measures yet",
    );
  }

  // Repoint ingredient lines to the winner (FK is ON DELETE SET NULL — an
  // explicit update keeps the references instead of nulling them).
  await tx
    .update(ingredientLines)
    .set({ foodId: winnerId })
    .where(eq(ingredientLines.foodId, loserId));

  // Demote the loser's key + display name (+ its own aliases) to alias rows
  // on the winner. Skip names the winner already matches under, dedupe the
  // batch — aliases are a PK (food_id, name), so onConflictDoNothing is the
  // safety net for concurrent merges too.
  const names = new Set<string>([loser.canonicalKey, loser.displayName]);
  const loserAliases = await tx
    .select({ name: foodAliases.name })
    .from(foodAliases)
    .where(eq(foodAliases.foodId, loserId));
  for (const a of loserAliases) names.add(a.name);
  // Names the winner already matches under are redundant — skip them.
  names.delete(winner.canonicalKey);
  names.delete(winner.displayName);
  if (names.size > 0) {
    await tx
      .insert(foodAliases)
      .values([...names].map((name) => ({ foodId: winnerId, name, source: "merge" as const })))
      .onConflictDoNothing();
  }

  // Tombstone the loser's id BEFORE deleting it: ids handed out by
  // foods.create are still in client hands; the redirect keeps them
  // resolvable (byId follows it) instead of failing an FK on the next
  // write (review finding raz.21 #5).
  await tx
    .insert(foodRedirects)
    .values({ foodId: loserId, mergedInto: winnerId })
    .onConflictDoNothing();

  // Deleting the loser cascades its original alias rows (the moved copies
  // above are on the winner) and its redirect (already replaced above).
  await tx.delete(foods).where(eq(foods.id, loserId));
}
