-- Recursive Earth canonical Auth UUID -> internal identity resolver.
-- Additive, narrowly scoped RPC. This migration does not mutate identities,
-- RECOIN state, wallets, balances, protected roots, or descendant records.
--
-- Apply only after the Owner-approved migration review and backup gate.
-- The unique identities.external_auth_id index enforces at most one mapping.
-- Inactive or missing identities return NULL; callers must fail closed.

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.identities') IS NULL THEN
    RAISE EXCEPTION 'Required canonical table public.identities is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'identities'
      AND column_name = 'id' AND data_type = 'uuid' AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'identities'
      AND column_name = 'external_auth_id' AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'identities'
      AND column_name = 'status' AND data_type = 'text' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Canonical identities table does not match resolver contract';
  END IF;

  -- Require a valid, non-partial, single-column unique index on the exact
  -- mapping column. Avoid parsing pg_indexes.indexdef, which is display text.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS ix
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = ix.indrelid
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = tbl.relnamespace
    JOIN pg_catalog.pg_attribute AS attr
      ON attr.attrelid = tbl.oid
      AND attr.attnum = ix.indkey[0]
    WHERE ns.nspname = 'public'
      AND tbl.relname = 'identities'
      AND ix.indisunique
      AND ix.indisvalid
      AND ix.indpred IS NULL
      AND ix.indnkeyatts = 1
      AND ix.indnatts = 1
      AND attr.attname = 'external_auth_id'
  ) THEN
    RAISE EXCEPTION 'A valid single-column unique identities.external_auth_id index is required';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.resolve_recursive_earth_sync_identity(
  p_external_auth_id uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT i.id
  FROM public.identities AS i
  WHERE i.external_auth_id = p_external_auth_id
    AND i.status = 'active'
$function$;

REVOKE ALL ON FUNCTION public.resolve_recursive_earth_sync_identity(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_recursive_earth_sync_identity(uuid)
  TO service_role;

COMMENT ON FUNCTION public.resolve_recursive_earth_sync_identity(uuid) IS
  'Returns only the active Recursive Earth internal identity UUID for a verified Supabase Auth UUID; service_role only.';
