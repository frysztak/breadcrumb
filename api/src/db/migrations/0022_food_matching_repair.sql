-- breadcrumb-iz2: repair the rows created by the malformed batched food
-- response. UUID-looking canonical keys are the folded form of another food's
-- id; only merge a row when that id exists, the language/display name agree,
-- and the malformed row has no nutrition or measure data to lose.
--
-- The smoked-paprika row was also over-broad before the LLM boundary was
-- hardened. Keep its distinguishing modifier in the canonical key before
-- resolving the UUID-key duplicates.
UPDATE "foods" AS "food"
SET "canonical_key" = 'papryka wedzona'
WHERE "food"."id" = '84dcf7d0-0b0a-4977-b727-1cbe2db4d74b'
  AND "food"."display_name" = 'papryka wędzona'
  AND "food"."canonical_key" = 'papryka'
  AND NOT EXISTS (
    SELECT 1
    FROM "foods" AS "other"
    WHERE "other"."id" <> "food"."id"
      AND "other"."language" = "food"."language"
      AND "other"."canonical_key" = 'papryka wedzona'
  );--> statement-breakpoint

CREATE TEMP TABLE "breadcrumb_iz2_food_repairs" (
  "loser_id" uuid PRIMARY KEY,
  "winner_id" uuid NOT NULL
) ON COMMIT DROP;--> statement-breakpoint

INSERT INTO "breadcrumb_iz2_food_repairs" ("loser_id", "winner_id")
SELECT "loser"."id", "winner"."id"
FROM "foods" AS "loser"
JOIN "foods" AS "winner"
  ON "winner"."id" = CASE
    WHEN "loser"."canonical_key"::text ~* '^[0-9a-f]{8}([ -][0-9a-f]{4}){3}[ -][0-9a-f]{12}$'
    THEN regexp_replace("loser"."canonical_key"::text, '[ -]', '', 'g')::uuid
  END
WHERE "loser"."canonical_key"::text ~* '^[0-9a-f]{8}([ -][0-9a-f]{4}){3}[ -][0-9a-f]{12}$'
  AND "winner"."id" <> "loser"."id"
  AND "winner"."canonical_key"::text !~* '^[0-9a-f]{8}([ -][0-9a-f]{4}){3}[ -][0-9a-f]{12}$'
  AND "winner"."language" = "loser"."language"
  AND lower(btrim("winner"."display_name")) = lower(btrim("loser"."display_name"))
  AND NOT EXISTS (
    SELECT 1
    FROM "food_nutrition"
    WHERE "food_nutrition"."food_id" = "loser"."id"
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "food_measures"
    WHERE "food_measures"."food_id" = "loser"."id"
  );--> statement-breakpoint

-- Keep ingredient references and persisted review chips pointing at the
-- canonical winner before deleting the duplicate rows.
UPDATE "ingredient_lines" AS "line"
SET "food_id" = "repair"."winner_id"
FROM "breadcrumb_iz2_food_repairs" AS "repair"
WHERE "line"."food_id" = "repair"."loser_id";--> statement-breakpoint

UPDATE "ingredient_lines" AS "line"
SET "candidate_food_ids" = "mapped"."candidate_food_ids"
FROM (
  SELECT "source"."id",
    array_agg(
      coalesce("repair"."winner_id", "candidate"."candidate_id")
      ORDER BY "candidate"."ordinal"
    ) AS "candidate_food_ids"
  FROM "ingredient_lines" AS "source"
  CROSS JOIN LATERAL unnest("source"."candidate_food_ids")
    WITH ORDINALITY AS "candidate"("candidate_id", "ordinal")
  LEFT JOIN "breadcrumb_iz2_food_repairs" AS "repair"
    ON "repair"."loser_id" = "candidate"."candidate_id"
  GROUP BY "source"."id"
  HAVING bool_or("repair"."loser_id" IS NOT NULL)
) AS "mapped"
WHERE "line"."id" = "mapped"."id";--> statement-breakpoint

-- Preserve any real aliases and stale ids while excluding the malformed key
-- itself. The live loser row has no nutrition/measures by construction.
INSERT INTO "food_aliases" ("food_id", "name", "source")
SELECT "repair"."winner_id", "alias"."name", "alias"."source"
FROM "food_aliases" AS "alias"
JOIN "breadcrumb_iz2_food_repairs" AS "repair"
  ON "repair"."loser_id" = "alias"."food_id"
WHERE "alias"."name"::text !~* '^[0-9a-f]{8}([ -][0-9a-f]{4}){3}[ -][0-9a-f]{12}$'
ON CONFLICT DO NOTHING;--> statement-breakpoint

INSERT INTO "food_redirects" ("food_id", "merged_into")
SELECT "loser_id", "winner_id"
FROM "breadcrumb_iz2_food_repairs"
ON CONFLICT ("food_id") DO UPDATE
SET "merged_into" = EXCLUDED."merged_into";--> statement-breakpoint

UPDATE "food_redirects" AS "redirect"
SET "merged_into" = "repair"."winner_id"
FROM "breadcrumb_iz2_food_repairs" AS "repair"
WHERE "redirect"."merged_into" = "repair"."loser_id";--> statement-breakpoint

DELETE FROM "food_aliases" AS "alias"
USING "breadcrumb_iz2_food_repairs" AS "repair"
WHERE "alias"."food_id" = "repair"."loser_id";--> statement-breakpoint

DELETE FROM "foods" AS "food"
USING "breadcrumb_iz2_food_repairs" AS "repair"
WHERE "food"."id" = "repair"."loser_id";--> statement-breakpoint

-- These two review rows were computed while the smoked-paprika key was just
-- "papryka". Clear the sole stale chip instead of silently attaching either
-- hot or sweet paprika to the smoked food; the next matching run can compute
-- fresh suggestions under the repaired key.
UPDATE "ingredient_lines"
SET "candidate_food_ids" = NULL,
    "candidate_food_names" = NULL
WHERE "match_state" = 'unmatched'
  AND lower("food_text") IN ('papryki ostrej', 'papryki słodkiej')
  AND cardinality("candidate_food_ids") = 1
  AND "candidate_food_ids"[1] = '84dcf7d0-0b0a-4977-b727-1cbe2db4d74b'::uuid;
