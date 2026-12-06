-- PROPOSAL ONLY — do not execute on the live project without separate Owner approval.
-- Narrow identity/session RPC boundary. This file intentionally excludes the
-- general compatibility bridge, RECOIN, application-state projections, and
-- all descendant/root/lineage writes.
--
-- Preconditions verified by the current read-only schema review:
--   public.identities(id uuid, external_auth_id uuid, status text)
--   private.recursive_earth_auth_sessions is defined in
--   docs/IDENTITY_SESSION_PERSISTENCE.proposed.sql
--
-- The application server MUST verify the Supabase access token with Auth
-- (getUser / verified claims) before calling the identity resolver. The RPC
-- accepts only the verified Auth UUID; it is not a JWT verifier.
--
-- SECURITY DEFINER functions below are deliberately narrow wrappers. They
-- check the PostgREST JWT role claim is exactly service_role, use an empty
-- search_path, qualify every object, and are not executable by PUBLIC,
-- anon, or authenticated. The migration owner must be a trusted role that
-- owns/bypasses RLS on the private session table.

create or replace function public.re_recursive_earth_resolve_identity(
  p_external_auth_user_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_identity_id uuid;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_external_auth_user_id is null then
    raise invalid_parameter_value using message = 'external Auth user UUID is required';
  end if;

  select i.id
    into v_identity_id
  from public.identities as i
  where i.external_auth_id = p_external_auth_user_id
    and i.status = 'active';

  return v_identity_id;
end
$function$;

create or replace function public.re_recursive_earth_session_issue(
  p_session_id uuid,
  p_identity_id uuid,
  p_auth_provider text,
  p_external_auth_user_id uuid,
  p_external_auth_session_id uuid,
  p_token_sha256 text,
  p_issued_at timestamptz,
  p_expires_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_identity_active boolean;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_session_id is null or p_identity_id is null
     or p_issued_at is null or p_expires_at is null
     or p_expires_at <= p_issued_at
     or p_token_sha256 is null
     or p_token_sha256 !~ '^[0-9a-f]{64}$'
     or p_auth_provider is null
     or p_auth_provider not in ('local', 'supabase') then
    raise invalid_parameter_value using message = 'invalid session issue arguments';
  end if;

  if p_auth_provider = 'local'
     and (p_external_auth_user_id is not null or p_external_auth_session_id is not null) then
    raise invalid_parameter_value using message = 'local sessions cannot carry Supabase Auth identifiers';
  end if;

  if p_auth_provider = 'supabase'
     and (p_external_auth_user_id is null or p_external_auth_session_id is null) then
    raise invalid_parameter_value using message = 'Supabase sessions require both Auth UUIDs';
  end if;

  select (i.status = 'active'
          and (p_auth_provider = 'local'
               or i.external_auth_id = p_external_auth_user_id))
    into v_identity_active
  from public.identities as i
  where i.id = p_identity_id;

  if coalesce(v_identity_active, false) is not true then
    raise insufficient_privilege using message = 'identity is missing, inactive, or not bound to Auth user';
  end if;

  insert into private.recursive_earth_auth_sessions (
    id, identity_id, auth_provider, external_auth_user_id,
    external_auth_session_id, token_sha256, issued_at, expires_at
  ) values (
    p_session_id, p_identity_id, p_auth_provider, p_external_auth_user_id,
    p_external_auth_session_id, p_token_sha256, p_issued_at, p_expires_at
  );

  return true;
end
$function$;

create or replace function public.re_recursive_earth_session_authorize(
  p_session_id uuid,
  p_identity_id uuid,
  p_auth_provider text,
  p_external_auth_user_id uuid,
  p_external_auth_session_id uuid,
  p_token_sha256 text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_session_id is null or p_identity_id is null
     or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}
    select 1
    from private.recursive_earth_auth_sessions as s
    join public.identities as i on i.id = s.identity_id
    where s.id = p_session_id
      and s.identity_id = p_identity_id
      and s.auth_provider = p_auth_provider
      and s.external_auth_user_id is not distinct from p_external_auth_user_id
      and s.external_auth_session_id is not distinct from p_external_auth_session_id
      and s.token_sha256 = p_token_sha256
      and s.revoked_at is null
      and s.expires_at > pg_catalog.clock_timestamp()
      and i.status = 'active'
      and (s.auth_provider = 'local'
           or i.external_auth_id = s.external_auth_user_id)
  );
end
$function$;

create or replace function public.re_recursive_earth_session_revoke(
  p_session_id uuid,
  p_identity_id uuid,
  p_token_sha256 text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_session_id is null or p_identity_id is null
     or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  update private.recursive_earth_auth_sessions as s
     set revoked_at = coalesce(s.revoked_at, pg_catalog.clock_timestamp())
   where s.id = p_session_id
     and s.identity_id = p_identity_id
     and s.token_sha256 = p_token_sha256;

  return found;
end
$function$;

create or replace function public.re_recursive_earth_session_revoke_auth_session(
  p_external_auth_user_id uuid,
  p_external_auth_session_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_external_auth_user_id is null or p_external_auth_session_id is null then
    raise invalid_parameter_value using message = 'both Supabase Auth UUIDs are required';
  end if;

  update private.recursive_earth_auth_sessions as s
     set revoked_at = coalesce(s.revoked_at, pg_catalog.clock_timestamp())
   where s.auth_provider = 'supabase'
     and s.external_auth_user_id = p_external_auth_user_id
     and s.external_auth_session_id = p_external_auth_session_id
     and s.revoked_at is null;

  get diagnostics v_count = row_count;
  return v_count;
end
$function$;

-- SECURITY DEFINER is not a substitute for function-level authorization.
-- Explicitly remove PostgreSQL's default PUBLIC EXECUTE grant.
revoke all on function public.re_recursive_earth_resolve_identity(uuid)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_issue(uuid, uuid, text, uuid, uuid, text, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_authorize(uuid, uuid, text, uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_revoke(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_revoke_auth_session(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.re_recursive_earth_resolve_identity(uuid) to service_role;
grant execute on function public.re_recursive_earth_session_issue(uuid, uuid, text, uuid, uuid, text, timestamptz, timestamptz) to service_role;
grant execute on function public.re_recursive_earth_session_authorize(uuid, uuid, text, uuid, uuid, text) to service_role;
grant execute on function public.re_recursive_earth_session_revoke(uuid, uuid, text) to service_role;
grant execute on function public.re_recursive_earth_session_revoke_auth_session(uuid, uuid) to service_role;

-- Deliberately no raw bearer/refresh token, password, cookie, or JWT storage.
-- Deliberately no DELETE function or DELETE privilege.
-- The Auth session revocation RPC above revokes Recursive Earth app sessions
-- bound to the Auth session_id only. It does NOT revoke the underlying
-- Supabase refresh-token family. The server must call Supabase Auth signOut
-- with the user's verified access JWT (scope: local) when full Auth logout is
-- required; Supabase access JWTs can remain valid until exp.
--
-- Deployment order when separately approved:
--   1. Apply IDENTITY_SESSION_PERSISTENCE.proposed.sql.
--   2. Apply this file.
--   3. Verify role grants, function definitions, and table RLS.
--   4. Only then implement a Supabase RPC repository adapter and run live
--      integration tests. Do not enable legacy adoption as a steady state.
 then
    return false;
  end if;

  return exists (
    select 1
    from private.recursive_earth_auth_sessions as s
    join public.identities as i on i.id = s.identity_id
    where s.id = p_session_id
      and s.identity_id = p_identity_id
      and s.auth_provider = p_auth_provider
      and s.external_auth_user_id is not distinct from p_external_auth_user_id
      and s.external_auth_session_id is not distinct from p_external_auth_session_id
      and s.token_sha256 = p_token_sha256
      and s.revoked_at is null
      and s.expires_at > pg_catalog.clock_timestamp()
      and i.status = 'active'
      and (s.auth_provider = 'local'
           or i.external_auth_id = s.external_auth_user_id)
  );
end
$function$;

create or replace function public.re_recursive_earth_session_revoke(
  p_session_id uuid,
  p_identity_id uuid,
  p_token_sha256 text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_session_id is null or p_identity_id is null
     or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  update private.recursive_earth_auth_sessions as s
     set revoked_at = coalesce(s.revoked_at, pg_catalog.clock_timestamp())
   where s.id = p_session_id
     and s.identity_id = p_identity_id
     and s.token_sha256 = p_token_sha256;

  return found;
end
$function$;

create or replace function public.re_recursive_earth_session_revoke_auth_session(
  p_external_auth_user_id uuid,
  p_external_auth_session_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise insufficient_privilege using message = 'service role required';
  end if;

  if p_external_auth_user_id is null or p_external_auth_session_id is null then
    raise invalid_parameter_value using message = 'both Supabase Auth UUIDs are required';
  end if;

  update private.recursive_earth_auth_sessions as s
     set revoked_at = coalesce(s.revoked_at, pg_catalog.clock_timestamp())
   where s.auth_provider = 'supabase'
     and s.external_auth_user_id = p_external_auth_user_id
     and s.external_auth_session_id = p_external_auth_session_id
     and s.revoked_at is null;

  get diagnostics v_count = row_count;
  return v_count;
end
$function$;

-- SECURITY DEFINER is not a substitute for function-level authorization.
-- Explicitly remove PostgreSQL's default PUBLIC EXECUTE grant.
revoke all on function public.re_recursive_earth_resolve_identity(uuid)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_issue(uuid, uuid, text, uuid, uuid, text, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_authorize(uuid, uuid, text, uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_revoke(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.re_recursive_earth_session_revoke_auth_session(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.re_recursive_earth_resolve_identity(uuid) to service_role;
grant execute on function public.re_recursive_earth_session_issue(uuid, uuid, text, uuid, uuid, text, timestamptz, timestamptz) to service_role;
grant execute on function public.re_recursive_earth_session_authorize(uuid, uuid, text, uuid, uuid, text) to service_role;
grant execute on function public.re_recursive_earth_session_revoke(uuid, uuid, text) to service_role;
grant execute on function public.re_recursive_earth_session_revoke_auth_session(uuid, uuid) to service_role;

-- Deliberately no raw bearer/refresh token, password, cookie, or JWT storage.
-- Deliberately no DELETE function or DELETE privilege.
-- The Auth session revocation RPC above revokes Recursive Earth app sessions
-- bound to the Auth session_id only. It does NOT revoke the underlying
-- Supabase refresh-token family. The server must call Supabase Auth signOut
-- with the user's verified access JWT (scope: local) when full Auth logout is
-- required; Supabase access JWTs can remain valid until exp.
--
-- Deployment order when separately approved:
--   1. Apply IDENTITY_SESSION_PERSISTENCE.proposed.sql.
--   2. Apply this file.
--   3. Verify role grants, function definitions, and table RLS.
--   4. Only then implement a Supabase RPC repository adapter and run live
--      integration tests. Do not enable legacy adoption as a steady state.
