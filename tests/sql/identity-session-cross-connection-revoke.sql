-- Independent connection fixture for shared durable session persistence.
SET request.jwt.claims = '{"role":"service_role"}';
DO $test$
BEGIN
  IF NOT public.re_recursive_earth_session_revoke(
    '99999999-9999-4999-8999-999999999999',
    '11111111-1111-4111-8111-111111111111',
    repeat('f', 64)
  ) THEN
    RAISE EXCEPTION 'cross-connection session revocation failed';
  END IF;
END
$test$;
SELECT 'cross-connection session revocation passed' AS result;
