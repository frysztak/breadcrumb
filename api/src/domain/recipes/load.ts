import { asc, eq, inArray } from "drizzle-orm";

import type { Db, DbTx } from "../../db/client.js";
import {
  blobs,
  foods,
  ingredientLines,
  recipeImages,
  recipeTags,
  recipes,
  sources,
  steps,
  tags,
  users,
  type Source,
} from "../../db/schema/index.js";

/**
 * The full-recipe shape every read returns (recipes.byId, and the create /
 * update responses so the editor gets the same document it posted, with the
 * resolved ids). The loader is deliberately N+1-friendly: it reads one
 * recipe's rows, so a handful of small queries beats one giant join, and it
 * works on both the API's db and a caller's transaction.
 */

export interface FullRecipe {
  id: string;
  title: string;
  language: string | null;
  servings: string | null;
  notes: string | null;
  state: "draft" | "reviewed";
  authorUserId: string | null;
  authorDisplayName: string | null;
  importedByUserId: string | null;
  importedByDisplayName: string | null;
  mainImageId: string | null;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** The blob thumb route for the main image; null when none/absent thumb. */
  mainImageThumbUrl: string | null;
  tags: Array<{ id: string; name: string }>;
  steps: Array<{
    id: string;
    position: number;
    text: string;
    /** Named section heading (2dn.23); null = ungrouped step. */
    section: string | null;
  }>;
  ingredientLines: Array<{
    id: string;
    position: number;
    /** Named section heading (2dn.23); null = ungrouped line. */
    section: string | null;
    quantityMin: string | null;
    quantityMax: string | null;
    quantityRaw: string | null;
    unit: string | null;
    foodId: string | null;
    prepNote: string | null;
    rawText: string;
    matchState: "matched" | "unmatched" | "ambiguous";
    /** The matched food's display name, null when food_id is null. */
    foodName: string | null;
    /** The parser's food string (2dn.22: the 'Create new food' suggestion's
     * pre-fill). Null = the parser never produced one. */
    foodText: string | null;
    /** Near-candidate chips persisted by match_foods (2dn.22), resolved to
     * display names here — one small query per recipe, no model calls. */
    candidateFoods: Array<{ id: string; displayName: string }>;
    /** LLM-generated name chips for zero-candidate lines (breadcrumb-81n),
     * plain text — click-to-create suggestions for foods.create. */
    candidateFoodNames: string[];
  }>;
  images: Array<{
    id: string;
    blobId: string;
    position: number;
    url: string;
    thumbUrl: string | null;
  }>;
  sources: Source[];
}

export async function loadRecipe(
  db: Db | DbTx,
  recipeId: string,
): Promise<FullRecipe | null> {
  const [recipe] = await db
    .select()
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .limit(1);
  if (recipe === undefined) return null;

  // The main image's thumb (blob-side) — skipped entirely when no main image.
  const mainThumb =
    recipe.mainImageId === null
      ? []
      : await db
          .select({ thumbKey: blobs.thumbKey, blobId: blobs.id })
          .from(recipeImages)
          .innerJoin(blobs, eq(blobs.id, recipeImages.blobId))
          .where(eq(recipeImages.id, recipe.mainImageId))
          .limit(1);

  const userName = async (userId: string | null): Promise<string | null> => {
    if (userId === null) return null;
    const [user] = await db
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return user?.displayName ?? null;
  };

  const [
    tagRows,
    stepRows,
    lineRows,
    imageRows,
    sourceRows,
    authorDisplayName,
    importedByDisplayName,
  ] = await Promise.all([
    db
      .select({ id: tags.id, name: tags.name })
      .from(recipeTags)
      .innerJoin(tags, eq(tags.id, recipeTags.tagId))
      .where(eq(recipeTags.recipeId, recipeId))
      .orderBy(tags.name),
    db
      .select()
      .from(steps)
      .where(eq(steps.recipeId, recipeId))
      .orderBy(asc(steps.position)),
    db
      .select({
        id: ingredientLines.id,
        position: ingredientLines.position,
        section: ingredientLines.section,
        quantityMin: ingredientLines.quantityMin,
        quantityMax: ingredientLines.quantityMax,
        quantityRaw: ingredientLines.quantityRaw,
        unit: ingredientLines.unit,
        foodId: ingredientLines.foodId,
        prepNote: ingredientLines.prepNote,
        rawText: ingredientLines.rawText,
        matchState: ingredientLines.matchState,
        foodName: foods.displayName,
        foodText: ingredientLines.foodText,
        candidateFoodIds: ingredientLines.candidateFoodIds,
        candidateFoodNames: ingredientLines.candidateFoodNames,
      })
      .from(ingredientLines)
      .leftJoin(foods, eq(foods.id, ingredientLines.foodId))
      .where(eq(ingredientLines.recipeId, recipeId))
      .orderBy(asc(ingredientLines.position)),
    db
      .select({
        id: recipeImages.id,
        blobId: recipeImages.blobId,
        position: recipeImages.position,
        thumbKey: blobs.thumbKey,
      })
      .from(recipeImages)
      .leftJoin(blobs, eq(blobs.id, recipeImages.blobId))
      .where(eq(recipeImages.recipeId, recipeId))
      .orderBy(asc(recipeImages.position)),
    db
      .select()
      .from(sources)
      .where(eq(sources.recipeId, recipeId))
      .orderBy(asc(sources.capturedAt)),
    userName(recipe.authorUserId),
    userName(recipe.importedByUserId),
  ]);

  // Resolve candidate chip ids to display names (2dn.22). One query per
  // recipe, skipped entirely when no line carries suggestions. A candidate
  // that has since been merged away simply does not render — the human
  // keeps the unmatched default or uses the create suggestion.
  const candidateIds = [
    ...new Set(lineRows.flatMap((line) => line.candidateFoodIds ?? [])),
  ];
  const candidateNames = new Map<string, string>();
  if (candidateIds.length > 0) {
    const rows = await db
      .select({ id: foods.id, displayName: foods.displayName })
      .from(foods)
      .where(inArray(foods.id, candidateIds));
    for (const row of rows) candidateNames.set(row.id, row.displayName);
  }

  return {
    ...recipe,
    authorDisplayName,
    importedByDisplayName,
    mainImageThumbUrl:
      mainThumb[0] !== undefined && mainThumb[0].thumbKey !== null
        ? `/api/blobs/${mainThumb[0].blobId}/thumb`
        : null,
    tags: tagRows,
    steps: stepRows,
    ingredientLines: lineRows.map(
      ({ candidateFoodIds: ids, ...line }) => ({
        ...line,
        candidateFoods: (ids ?? []).flatMap((id) => {
          const displayName = candidateNames.get(id);
          return displayName === undefined ? [] : [{ id, displayName }];
        }),
        candidateFoodNames: line.candidateFoodNames ?? [],
      }),
    ),
    images: imageRows.map((img) => ({
      id: img.id,
      blobId: img.blobId,
      position: img.position,
      url: `/api/blobs/${img.blobId}`,
      thumbUrl: img.thumbKey === null ? null : `/api/blobs/${img.blobId}/thumb`,
    })),
    sources: sourceRows,
  };
}
