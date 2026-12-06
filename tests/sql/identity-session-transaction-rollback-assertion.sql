-- Run in a fresh PostgreSQL connection: rolled-back session must not exist.
SET request.jwt.claims = '{"role":"service_role"}';
DO $test$
BEGIN
  IF public.re_recursive_earth_session_authorize(
    '88888888-8888-4888-8888-888888888888',
    '11111111-1111-4111-8111-111111111111',
    'supabase',
    '22222222-2222-4222-8222-222222222222',
    NULL,
    repeat('e', 64)
  ) THEN
    RAISE EXCEPTION 'rolled-back session was visible to a new connection';
  END IF;
END
$test$;
SELECT 'transaction rollback isolation passed' AS result;
