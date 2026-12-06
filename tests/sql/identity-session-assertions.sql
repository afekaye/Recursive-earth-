-- Runs only in the ephemeral PostgreSQL service created by the CI workflow.
\set ON_ERROR_STOP on

DO $privileges$
DECLARE
  fn text;
  has_public_execute boolean;
BEGIN
  IF NOT (SELECT c.relrowsecurity FROM pg_class c
          WHERE c.oid = 'private.recursive_earth_auth_sessions'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled on the private session table';
  END IF;
  IF has_schema_privilege('anon', 'private', 'USAGE')
     OR has_schema_privilege('authenticated', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'browser roles unexpectedly have private-schema usage';
  END IF;
  IF has_table_privilege('anon', 'private.recursive_earth_auth_sessions', 'SELECT')
     OR has_table_privilege('authenticated', 'private.recursive_earth_auth_sessions', 'SELECT') THEN
    RAISE EXCEPTION 'browser roles unexpectedly have session-table read access';
  END IF;
  IF NOT has_table_privilege('service_role', 'private.recursive_earth_auth_sessions', 'SELECT')
     OR NOT has_table_privilege('service_role', 'private.recursive_earth_auth_sessions', 'INSERT')
     OR NOT has_table_privilege('service_role', 'private.recursive_earth_auth_sessions', 'UPDATE')
     OR has_table_privilege('service_role', 'private.recursive_earth_auth_sessions', 'DELETE') THEN
    RAISE EXCEPTION 'service-role table privileges do not match the least-privilege contract';
  END IF;

  FOREACH fn IN ARRAY ARRAY[
    'public.re_recursive_earth_resolve_identity(uuid)',
    'public.re_recursive_earth_session_issue(uuid,uuid,text,uuid,uuid,text,timestamptz,timestamptz)',
    'public.re_recursive_earth_session_authorize(uuid,uuid,text,uuid,uuid,text)',
    'public.re_recursive_earth_session_revoke(uuid,uuid,text)',
    'public.re_recursive_earth_session_revoke_auth_session(uuid,uuid)'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE')
       OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'RPC % is executable by a browser role', fn;
    END IF;
    SELECT EXISTS (
      SELECT 1
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
      WHERE p.oid = fn::regprocedure
        AND a.grantee = 0
        AND a.privilege_type = 'EXECUTE'
    ) INTO has_public_execute;
    IF has_public_execute THEN
      RAISE EXCEPTION 'RPC % is executable by PUBLIC', fn;
    END IF;
    IF NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot execute RPC %', fn;
    END IF;
  END LOOP;
END
$privileges$;

SET ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);

DO $lifecycle$
DECLARE
  identity_id constant uuid := '11111111-1111-4111-8111-111111111111';
  auth_user_id constant uuid := '22222222-2222-4222-8222-222222222222';
  auth_session_id constant uuid := '44444444-4444-4444-8444-444444444444';
  session_id constant uuid := '33333333-3333-4333-8333-333333333333';
  second_session_id constant uuid := '55555555-5555-4555-8555-555555555555';
  expired_session_id constant uuid := '66666666-6666-4666-8666-666666666666';
  token_hash constant text := repeat('a', 64);
  second_token_hash constant text := repeat('b', 64);
  expired_token_hash constant text := repeat('c', 64);
  resolved uuid;
  revoked_count integer;
BEGIN
  SELECT public.re_recursive_earth_resolve_identity(auth_user_id) INTO resolved;
  IF resolved IS DISTINCT FROM identity_id THEN
    RAISE EXCEPTION 'verified Auth UUID did not resolve to the active internal identity';
  END IF;

  IF NOT public.re_recursive_earth_session_issue(
    session_id, identity_id, 'supabase', auth_user_id, auth_session_id,
    token_hash, clock_timestamp(), clock_timestamp() + interval '1 hour'
  ) THEN
    RAISE EXCEPTION 'session issue did not return true';
  END IF;

  IF NOT public.re_recursive_earth_session_authorize(
    session_id, identity_id, 'supabase', auth_user_id, auth_session_id, token_hash
  ) THEN
    RAISE EXCEPTION 'new active session was not authorized';
  END IF;

  IF public.re_recursive_earth_session_authorize(
    session_id, identity_id, 'supabase', auth_user_id, auth_session_id, second_token_hash
  ) THEN
    RAISE EXCEPTION 'session authorized with the wrong token fingerprint';
  END IF;

  IF NOT public.re_recursive_earth_session_revoke(session_id, identity_id, token_hash) THEN
    RAISE EXCEPTION 'exact session revocation failed';
  END IF;

  IF public.re_recursive_earth_session_authorize(
    session_id, identity_id, 'supabase', auth_user_id, auth_session_id, token_hash
  ) THEN
    RAISE EXCEPTION 'revoked session remained authorized';
  END IF;

  IF NOT public.re_recursive_earth_session_issue(
    second_session_id, identity_id, 'supabase', auth_user_id, auth_session_id,
    second_token_hash, clock_timestamp(), clock_timestamp() + interval '1 hour'
  ) THEN
    RAISE EXCEPTION 'second session issue failed';
  END IF;
  SELECT public.re_recursive_earth_session_revoke_auth_session(auth_user_id, auth_session_id)
    INTO revoked_count;
  IF revoked_count <> 1 THEN
    RAISE EXCEPTION 'Auth-session revocation affected %, expected 1', revoked_count;
  END IF;
  IF public.re_recursive_earth_session_authorize(
    second_session_id, identity_id, 'supabase', auth_user_id, auth_session_id, second_token_hash
  ) THEN
    RAISE EXCEPTION 'session remained active after Auth-session revocation';
  END IF;

  IF NOT public.re_recursive_earth_session_issue(
    expired_session_id, identity_id, 'local', NULL, NULL,
    expired_token_hash, clock_timestamp(), clock_timestamp() + interval '1 hour'
  ) THEN
    RAISE EXCEPTION 'local session issue failed';
  END IF;
  UPDATE private.recursive_earth_auth_sessions
     SET issued_at = clock_timestamp() - interval '2 hours',
         expires_at = clock_timestamp() - interval '1 hour'
   WHERE id = expired_session_id;
  IF public.re_recursive_earth_session_authorize(
    expired_session_id, identity_id, 'local', NULL, NULL, expired_token_hash
  ) THEN
    RAISE EXCEPTION 'expired session remained authorized';
  END IF;

  BEGIN
    PERFORM public.re_recursive_earth_session_issue(
      '77777777-7777-4777-8777-777777777777',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'supabase', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', NULL,
      repeat('d', 64), clock_timestamp(), clock_timestamp() + interval '1 hour'
    );
    RAISE EXCEPTION 'inactive identity unexpectedly received a session';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public.re_recursive_earth_session_issue(
      '88888888-8888-4888-8888-888888888888',
      identity_id, 'supabase',
      '99999999-9999-4999-8999-999999999999', NULL,
      repeat('e', 64), clock_timestamp(), clock_timestamp() + interval '1 hour'
    );
    RAISE EXCEPTION 'mismatched Auth identity unexpectedly received a session';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$lifecycle$;

RESET ROLE;
SELECT 'identity/session PostgreSQL integration assertions passed' AS result;
