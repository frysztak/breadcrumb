CREATE EXTENSION IF NOT EXISTS vchord CASCADE;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS citext;

-- unaccent() is not IMMUTABLE, so a generated column cannot call it directly.
-- This wrapper lets search_tsv be GENERATED ALWAYS AS (to_tsvector('simple',
-- immutable_unaccent(title))); the regdictionary is pinned to public so the
-- function does not depend on search_path.
CREATE FUNCTION immutable_unaccent(text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT public.unaccent('public.unaccent', $1) $$;
