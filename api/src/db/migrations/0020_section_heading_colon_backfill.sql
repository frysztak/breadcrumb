-- Canonicalize existing section headings to the shared write contract:
-- collapse whitespace, remove terminal colon punctuation, and turn an empty
-- result into NULL. Internal colons (for example, "Time: 10") are preserved.
UPDATE "ingredient_lines"
SET "section" = NULLIF(
  btrim(
    regexp_replace(
      btrim(regexp_replace("section", '\s+', ' ', 'g')),
      '(:\s*)+\s*$',
      ''
    )
  ),
  ''
)
WHERE "section" IS NOT NULL;--> statement-breakpoint
UPDATE "steps"
SET "section" = NULLIF(
  btrim(
    regexp_replace(
      btrim(regexp_replace("section", '\s+', ' ', 'g')),
      '(:\s*)+\s*$',
      ''
    )
  ),
  ''
)
WHERE "section" IS NOT NULL;
