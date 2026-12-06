-- Independent connection fixture for shared durable session persistence.
SET request.jwt.claims = '{"role":"service_role"}';
SELECT public.re_recursive_earth_session_issue(
  '99999999-9999-4999-8999-999999999999',
  '11111111-1111-4111-8111-111111111111',
  'supabase',
  '22222222-2222-4222-8222-222222222222',
  NULL,
  repeat('f', 64),
  clock_timestamp(),
  clock_timestamp() + interval '1 hour'
) AS issued;
