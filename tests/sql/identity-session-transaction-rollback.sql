-- Deliberately roll back an otherwise valid session issue transaction.
SET request.jwt.claims = '{"role":"service_role"}';
BEGIN;
SELECT public.re_recursive_earth_session_issue(
  '88888888-8888-4888-8888-888888888888',
  '11111111-1111-4111-8111-111111111111',
  'supabase',
  '22222222-2222-4222-8222-222222222222',
  NULL,
  repeat('e', 64),
  clock_timestamp(),
  clock_timestamp() + interval '1 hour'
) AS issued_inside_transaction;
ROLLBACK;
SELECT 'session issue transaction rolled back' AS result;
