import { sql } from "drizzle-orm";

import {
  blobs,
  recipeImages,
  recipes,
  recipeTags,
  tags,
} from "../../db/schema/index.js";

/**
 * The recipe card projection shared by every grid-style read (recipes.list,
 * collections.byId — breadcrumb-raz.17). One definition so the two surfaces
 * cannot drift apart.
 *
 * NOTE: column refs inside these raw templates are FULLY-QUALIFIED literals
 * (sql.raw), NOT ${col} interpolations — drizzle renders interpolated
 * columns unqualified inside a raw template, and an unqualified "id"
 * becomes ambiguous across the joins (the pitfall documented in
 * foods.ts's usageCountExpr). The qualified form also keeps the subqueries
 * valid when the outer query joins other tables (collections.byId joins
 * collection_recipes, which has no id/name collision, but the principle
 * holds).
 *
 * SECTION HEADINGS (2dn.23 audit decision): no change needed — the card
 * projection carries NO step or ingredient content at all, so headings can
 * never leak into the grid. Only the full-document loader (load.ts) selects
 * section columns.
 */
export const recipeCardTagsExpr = sql<string[]>`(
  select coalesce(array_agg(${sql.raw(`"tags"."name"`)} order by ${sql.raw(`"tags"."name"`)}), '{}'::text[])
  from ${recipeTags}
  join ${tags} on ${sql.raw(`"tags"."id"`)} = ${sql.raw(`"recipe_tags"."tag_id"`)}
  where ${sql.raw(`"recipe_tags"."recipe_id"`)} = ${sql.raw(`"recipes"."id"`)}
)`;

export const recipeCardThumbExpr = sql<string | null>`(
  select case when ${sql.raw(`"blobs"."thumb_key"`)} is not null
    then '/api/blobs/' || ${sql.raw(`"blobs"."id"`)}::text || '/thumb'
  end
  from ${recipeImages}
  join ${blobs} on ${sql.raw(`"blobs"."id"`)} = ${sql.raw(`"recipe_images"."blob_id"`)}
  where ${sql.raw(`"recipe_images"."id"`)} = ${sql.raw(`"recipes"."main_image_id"`)}
)`;

export const recipeCardColumns = {
  id: recipes.id,
  title: recipes.title,
  servings: recipes.servings,
  state: recipes.state,
  createdAt: recipes.createdAt,
};

/** The full card SELECT shape; spread into a .select() alongside extra
 * fields (cursors, positions). */
export const recipeCardSelect = {
  ...recipeCardColumns,
  tags: recipeCardTagsExpr,
  mainImageThumbUrl: recipeCardThumbExpr,
};

/** The card shape sent to clients. */
export interface RecipeCard {
  id: string;
  title: string;
  servings: string | null;
  state: "draft" | "reviewed";
  createdAt: Date;
  tags: string[];
  mainImageThumbUrl: string | null;
}
