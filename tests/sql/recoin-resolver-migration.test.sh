#!/usr/bin/env bash
set -euo pipefail

migration="supabase/migrations/20261213020000_resolve_recursive_earth_sync_identity.sql"

psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

CREATE TABLE public.identities (
  id uuid PRIMARY KEY,
  external_auth_id uuid,
  status text NOT NULL
);
CREATE UNIQUE INDEX identities_external_auth_id_key
  ON public.identities (external_auth_id);
ALTER TABLE public.identities ENABLE ROW LEVEL SECURITY;

INSERT INTO public.identities (id, external_auth_id, status) VALUES
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'disabled');
SQL

psql -v ON_ERROR_STOP=1 -f "$migration"

psql -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  function_oid oid := 'public.resolve_recursive_earth_sync_identity(uuid)'::regprocedure;
  function_is_definer boolean;
  function_owner oid;
  function_config text[];
  table_owner oid;
  owner_bypasses_rls boolean;
  force_row_security boolean;
  row_security_enabled boolean;
BEGIN
  IF NOT has_function_privilege('service_role', function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role must be able to execute resolver';
  END IF;
  IF has_function_privilege('anon', function_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'anon/authenticated must not be able to execute resolver';
  END IF;
  IF has_table_privilege('service_role', 'public.identities', 'SELECT') THEN
    RAISE EXCEPTION 'service_role must not receive direct identities SELECT';
  END IF;
  SELECT prosecdef, proowner, proconfig
    INTO function_is_definer, function_owner, function_config
    FROM pg_catalog.pg_proc WHERE oid = function_oid;
  IF function_is_definer IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'resolver must be SECURITY DEFINER';
  END IF;
  IF function_owner = 'service_role'::regrole THEN
    RAISE EXCEPTION 'resolver owner must not be the service_role caller';
  END IF;
  IF NOT has_table_privilege(function_owner, 'public.identities', 'SELECT') THEN
    RAISE EXCEPTION 'resolver function owner must be able to read canonical identities';
  END IF;
  IF function_config IS NULL OR NOT ('search_path=""' = ANY(function_config)) THEN
    RAISE EXCEPTION 'resolver must pin an empty search_path';
  END IF;
  SELECT relowner, relrowsecurity, relforcerowsecurity
    INTO table_owner, row_security_enabled, force_row_security
    FROM pg_catalog.pg_class WHERE oid = 'public.identities'::regclass;
  SELECT rolbypassrls INTO owner_bypasses_rls
    FROM pg_catalog.pg_roles WHERE oid = function_owner;
  IF row_security_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'fixture must exercise identities with RLS enabled';
  END IF;
  IF NOT (owner_bypasses_rls OR
          (function_owner = table_owner AND force_row_security IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'resolver owner must bypass identities RLS or own a non-FORCE-RLS table';
  END IF;
END
$$;
SQL

psql -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE service_role;
DO $resolver_test$
BEGIN
  IF public.resolve_recursive_earth_sync_identity('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
       IS DISTINCT FROM '11111111-1111-4111-8111-111111111111'::uuid THEN
    RAISE EXCEPTION 'active mapping did not resolve to canonical internal identity';
  END IF;
  IF public.resolve_recursive_earth_sync_identity('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') IS NOT NULL THEN
    RAISE EXCEPTION 'inactive mapping must resolve to NULL';
  END IF;
  IF public.resolve_recursive_earth_sync_identity('cccccccc-cccc-4ccc-8ccc-cccccccccccc') IS NOT NULL THEN
    RAISE EXCEPTION 'missing mapping must resolve to NULL';
  END IF;
END
$resolver_test$;
RESET ROLE;
SQL

# A partial unique index is insufficient: NULL/missing rows and partial
# predicates must not satisfy the migration's exact mapping uniqueness gate.
psql -v ON_ERROR_STOP=1 <<'SQL'
DROP INDEX public.identities_external_auth_id_key;
CREATE UNIQUE INDEX identities_external_auth_id_key
  ON public.identities (external_auth_id)
  WHERE status = 'active';
SQL

if psql -v ON_ERROR_STOP=1 -f "$migration"; then
  echo "ERROR: migration accepted a partial unique index" >&2
  exit 1
fi

# Restore the exact required index and prove the migration remains repeatable.
psql -v ON_ERROR_STOP=1 <<'SQL'
DROP INDEX public.identities_external_auth_id_key;
CREATE UNIQUE INDEX identities_external_auth_id_key
  ON public.identities (external_auth_id);
SQL
psql -v ON_ERROR_STOP=1 -f "$migration"

echo "PASS: resolver migration, ACL boundary, active/inactive/missing mappings, and partial-index rejection"
