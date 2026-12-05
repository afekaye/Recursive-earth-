-- Executed only against the ephemeral PostgreSQL service in GitHub Actions.
-- The migration itself is applied to this disposable database, never to Supabase.

DO $privileges$
BEGIN
  IF pg_catalog.has_table_privilege('anon', 'recursive_earth_private.recoin_sync_state', 'SELECT') THEN
    RAISE EXCEPTION 'anon unexpectedly has RECOIN state table access';
  END IF;
  IF pg_catalog.has_table_privilege('authenticated', 'recursive_earth_private.recoin_sync_mutations', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated unexpectedly has RECOIN journal access';
  END IF;
  IF pg_catalog.has_function_privilege('anon', 'public.read_recursive_earth_recoin_snapshot()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon unexpectedly can execute RECOIN snapshot RPC';
  END IF;
  IF pg_catalog.has_function_privilege('authenticated', 'public.commit_recursive_earth_recoin_snapshot(bigint,uuid,jsonb,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated unexpectedly can execute RECOIN commit RPC';
  END IF;
  IF NOT (pg_catalog.has_table_privilege('service_role', 'recursive_earth_private.recoin_sync_state', 'SELECT')
      AND pg_catalog.has_table_privilege('service_role', 'recursive_earth_private.recoin_sync_state', 'INSERT')
      AND pg_catalog.has_table_privilege('service_role', 'recursive_earth_private.recoin_sync_state', 'UPDATE')) THEN
    RAISE EXCEPTION 'service_role is missing RECOIN state table privileges';
  END IF;
  IF NOT pg_catalog.has_function_privilege('service_role', 'public.read_recursive_earth_recoin_snapshot()', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role is missing RECOIN read RPC privilege';
  END IF;
  IF NOT pg_catalog.has_function_privilege('service_role', 'public.commit_recursive_earth_recoin_snapshot(bigint,uuid,jsonb,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role is missing RECOIN commit RPC privilege';
  END IF;
  IF pg_catalog.has_table_privilege('service_role', 'recursive_earth_private.recoin_sync_mutations', 'UPDATE') THEN
    RAISE EXCEPTION 'service_role must not update the append-only RECOIN journal';
  END IF;
  IF NOT (
    SELECT c.relrowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'recursive_earth_private' AND c.relname = 'recoin_sync_state'
  ) THEN
    RAISE EXCEPTION 'RECOIN state table must have RLS enabled';
  END IF;
  IF NOT (
    SELECT c.relrowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'recursive_earth_private' AND c.relname = 'recoin_sync_mutations'
  ) THEN
    RAISE EXCEPTION 'RECOIN mutation journal must have RLS enabled';
  END IF;
END
$privileges$;

SET ROLE service_role;

DO $transactions$
DECLARE
  initial_snapshot jsonb := pg_catalog.jsonb_build_object(
    'schema_version', 1,
    'wallets', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', 'wallet-a', 'balance', 100))
  );
  second_snapshot jsonb;
  result jsonb;
  observed jsonb;
BEGIN
  result := public.commit_recursive_earth_recoin_snapshot(
    0,
    '10000000-0000-4000-8000-000000000001',
    initial_snapshot,
    'owner-local-id',
    'owner@example.invalid',
    'wallet_transfer'
  );
  IF result->>'ok' <> 'false' OR result->>'reason' <> 'owner_bootstrap_required' THEN
    RAISE EXCEPTION 'non-Owner bootstrap action was not rejected: %', result;
  END IF;

  result := public.commit_recursive_earth_recoin_snapshot(
    0,
    '10000000-0000-4000-8000-000000000002',
    initial_snapshot,
    'owner-local-id',
    'owner@example.invalid',
    'owner_bootstrap'
  );
  IF result->>'ok' <> 'true' OR result->>'revision' <> '1' THEN
    RAISE EXCEPTION 'initial Owner bootstrap failed: %', result;
  END IF;

  second_snapshot := initial_snapshot || pg_catalog.jsonb_build_object('last_action', 'transfer');
  result := public.commit_recursive_earth_recoin_snapshot(
    1,
    '10000000-0000-4000-8000-000000000003',
    second_snapshot,
    'owner-local-id',
    'owner@example.invalid',
    'wallet_transfer'
  );
  IF result->>'ok' <> 'true' OR result->>'revision' <> '2' THEN
    RAISE EXCEPTION 'revision 1 to 2 commit failed: %', result;
  END IF;

  result := public.commit_recursive_earth_recoin_snapshot(
    1,
    '10000000-0000-4000-8000-000000000003',
    second_snapshot,
    'owner-local-id',
    'owner@example.invalid',
    'wallet_transfer'
  );
  IF result->>'ok' <> 'true' OR result->>'duplicate' <> 'true' OR result->>'revision' <> '2' THEN
    RAISE EXCEPTION 'idempotent retry was not recognized: %', result;
  END IF;

  result := public.commit_recursive_earth_recoin_snapshot(
    2,
    '10000000-0000-4000-8000-000000000003',
    initial_snapshot,
    'owner-local-id',
    'owner@example.invalid',
    'wallet_transfer'
  );
  IF result->>'ok' <> 'false' OR result->>'reason' <> 'idempotency_key_reused' THEN
    RAISE EXCEPTION 'idempotency-key reuse with a different snapshot was not rejected: %', result;
  END IF;

  result := public.commit_recursive_earth_recoin_snapshot(
    1,
    '10000000-0000-4000-8000-000000000004',
    initial_snapshot,
    'second-device-id',
    'second-device@example.invalid',
    'wallet_transfer'
  );
  IF result->>'ok' <> 'false' OR result->>'reason' <> 'revision_mismatch' OR result->>'current_revision' <> '2' THEN
    RAISE EXCEPTION 'stale device revision was not rejected: %', result;
  END IF;

  observed := public.read_recursive_earth_recoin_snapshot();
  IF observed->>'exists' <> 'true' OR observed->>'revision' <> '2'
     OR observed->'snapshot'->>'last_action' <> 'transfer' THEN
    RAISE EXCEPTION 'read RPC did not return the authoritative snapshot: %', observed;
  END IF;

  IF (SELECT pg_catalog.count(*) FROM recursive_earth_private.recoin_sync_mutations) <> 2 THEN
    RAISE EXCEPTION 'idempotency journal should contain exactly two committed mutations';
  END IF;
END
$transactions$;

RESET ROLE;
