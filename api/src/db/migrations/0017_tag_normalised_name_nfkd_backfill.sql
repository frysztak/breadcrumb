-- breadcrumb-raz.17 review: tag-name normalisation moved NFD -> NFKD
-- (domain/tags/normalise.ts). Rows written before the change still hold the
-- old NFD fold, which diverges from NFKD on compatibility characters
-- (e.g. name 'ﬁlet' kept normalised_name 'ﬁlet' under NFD; the new fold
-- computes 'filet' — a SELECT by 'filet' would miss the row and an INSERT
-- would collide on tags_name_unique). Recompute every normalised_name with
-- the SQL mirror of the TS fold, then reconcile the duplicates the
-- recompute exposes: merge each group's recipe_tags links into the
-- lexicographically-smallest id and delete the rest.
--
-- The unique index must be dropped FIRST: the recompute can transiently
-- collide two rows on normalised_name before the reconciliation runs.
DROP INDEX "tags_normalised_name_unique";--> statement-breakpoint
UPDATE "tags"
SET
	"normalised_name" = trim(
		regexp_replace(
			lower(
				replace(
					replace(
						regexp_replace(normalize("name", NFKD), E'[\u0300-\u036f]', '', 'g'),
						'ł',
						'l'
					),
					'Ł',
					'l'
				)
			),
			'\s+',
			' ',
			'g'
		)
	);--> statement-breakpoint
WITH "dups" AS (
	SELECT "normalised_name", min("id"::text) AS "keeper_id"
	FROM "tags"
	GROUP BY "normalised_name"
	HAVING count(*) > 1
)
INSERT INTO "recipe_tags" ("recipe_id", "tag_id")
SELECT "rt"."recipe_id", "d"."keeper_id"::uuid
FROM "recipe_tags" "rt"
JOIN "tags" "t" ON "t"."id" = "rt"."tag_id"
JOIN "dups" "d" ON "d"."normalised_name" = "t"."normalised_name"
WHERE "t"."id"::text <> "d"."keeper_id"
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "tags" "t"
USING (
	SELECT "normalised_name", min("id"::text) AS "keeper_id"
	FROM "tags"
	GROUP BY "normalised_name"
	HAVING count(*) > 1
) "d"
WHERE "t"."normalised_name" = "d"."normalised_name"
	AND "t"."id"::text <> "d"."keeper_id";--> statement-breakpoint
CREATE UNIQUE INDEX "tags_normalised_name_unique" ON "tags" USING btree ("normalised_name");
