// Food merge (TECH_DESIGN T8 "Merge", breadcrumb-raz.21/raz.22): one
// transaction — repoint ingredient_lines, keep the target's display name,
// demote the loser's canonical key + display name to alias rows, delete the
// loser. Retaining the loser's names as aliases means future matching
// resolves them instead of re-creating the food; merging without that just
// invites it back.
//
// Used by the food_canonicalise job (T15.5) and by foods.merge /
// foods.mergePreview (raz.22, admin-only). mergePreview runs the SAME
// preconditions (loadMergePair) so it can never describe a merge the real
// one would refuse.
//
// Phase 3 note: once food_nutrition / food_measures carry real data, this
// must also reconcile them. Until then a loser that carries nutrition or
// measures is REFUSED — silently dropping data is worse than a failed merge
// (an inline-created partial food never has rows here, so the canonicalise
// job is unaffected in practice).
import { eq, inArray, sql } from "drizzle-orm";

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

export interface MergePair {
  loser: typeof foods.$inferSelect;
  winner: typeof foods.$inferSelect;
}

/**
 * Loads both foods and runs the merge preconditions (raz.22): self-merge,
 * existence, same-language (VALIDATION naming both languages, UI_DESIGN
 * §9.3), and the Phase 3 nutrition/measures guard. Shared by merge and
 * mergePreview so the preview can never describe a merge the real one would
 * refuse.
 */
async function loadMergePair(
  tx: Db | DbTx,
  loserId: string,
  winnerId: string,
): Promise<MergePair> {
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
  // remap ingredients across language boundaries (onion ~ cebula). Naming
  // both languages keeps the error actionable (raz.22 step 1).
  if (loser.language !== winner.language) {
    throw new AppError(
      "VALIDATION",
      `cannot merge foods across languages: "${loser.language}" and "${winner.language}"`,
    );
  }

  // Defensive Phase 3 guard (see header). TODO(Phase 3): when nutrition /
  // measures carry real data, reconcile them onto the winner instead of
  // refusing — file the Phase 3 merge-reconciliation issue when it lands.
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
  return { loser, winner };
}

/** The alias rows a merge would add to the winner (raz.22 preview): the
 * loser's canonical key, display name and its own aliases, minus names the
 * winner already matches under (canonical key, display name AND its alias
 * rows — the insert would skip those via onConflictDoNothing, so the
 * preview must not count them as "to be created"). Sorted for stable
 * output.
 *
 * food_aliases.name is citext, so the DB treats "Twarozek" and "twarozek"
 * as the same row — the dedupe must fold case or the preview over-reports
 * (review finding raz.22 #2). The original case of the FIRST occurrence is
 * kept: alias rows are citext match targets, so the case is cosmetic but
 * free to preserve. */
async function aliasesToCreate(
  tx: Db | DbTx,
  loser: MergePair["loser"],
  winner: MergePair["winner"],
): Promise<string[]> {
  const names = new Map<string, string>(); // folded name -> original case
  for (const name of [loser.canonicalKey, loser.displayName]) {
    const folded = name.toLowerCase();
    if (!names.has(folded)) names.set(folded, name);
  }
  const [loserAliases, winnerAliases] = await Promise.all([
    tx
      .select({ name: foodAliases.name })
      .from(foodAliases)
      .where(eq(foodAliases.foodId, loser.id)),
    tx
      .select({ name: foodAliases.name })
      .from(foodAliases)
      .where(eq(foodAliases.foodId, winner.id)),
  ]);
  for (const a of loserAliases) {
    const folded = a.name.toLowerCase();
    if (!names.has(folded)) names.set(folded, a.name);
  }
  // Names the winner already matches under are redundant — skip them.
  // Folded: the compare is against citext rows, where case is meaningless.
  const winnerMatches = new Set<string>([
    winner.canonicalKey.toLowerCase(),
    winner.displayName.toLowerCase(),
    ...winnerAliases.map((a) => a.name.toLowerCase()),
  ]);
  return [...names]
    .filter(([folded]) => !winnerMatches.has(folded))
    .map(([, name]) => name)
    .sort();
}

/**
 * Non-mutating preview (raz.22): what merge would change — affected
 * ingredient_lines count and the alias rows to be created — so the DB
 * screen's confirm dialog (raz.26) can show the blast radius before a
 * destructive action. Runs the same preconditions as merge; touches nothing.
 */
export async function mergePreviewFood(opts: {
  loserId: string;
  winnerId: string;
  tx: Db | DbTx;
}): Promise<{
  loser: MergePair["loser"];
  winner: MergePair["winner"];
  affectedLines: number;
  aliasesToCreate: string[];
}> {
  const { loserId, winnerId, tx } = opts;
  const { loser, winner } = await loadMergePair(tx, loserId, winnerId);
  const [lineCount] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(ingredientLines)
    .where(eq(ingredientLines.foodId, loserId));
  return {
    loser,
    winner,
    affectedLines: lineCount?.n ?? 0,
    aliasesToCreate: await aliasesToCreate(tx, loser, winner),
  };
}

export async function mergeFood(opts: {
  loserId: string;
  winnerId: string;
  tx: Db | DbTx;
}): Promise<void> {
  const { loserId, winnerId, tx } = opts;
  const { loser, winner } = await loadMergePair(tx, loserId, winnerId);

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
  const names = await aliasesToCreate(tx, loser, winner);
  if (names.length > 0) {
    await tx
      .insert(foodAliases)
      .values(
        names.map((name) => ({
          foodId: winnerId,
          name,
          source: "merge" as const,
        })),
      )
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

  // Chained merges (P->B, then B->C): repoint tombstones that point AT the
  // loser before the delete, or the cascade (merged_into ON DELETE CASCADE)
  // destroys them and P becomes unresolvable — the exact failure
  // food_redirects exists to prevent (review finding raz.22 #1). Must run
  // before the delete below. Can't hit the row just inserted: its
  // merged_into is winnerId, never loserId (self-merge is rejected).
  await tx
    .update(foodRedirects)
    .set({ mergedInto: winnerId })
    .where(eq(foodRedirects.mergedInto, loserId));

  // Deleting the loser cascades its original alias rows (the moved copies
  // above are on the winner) and its redirect (already replaced above).
  await tx.delete(foods).where(eq(foods.id, loserId));
}
