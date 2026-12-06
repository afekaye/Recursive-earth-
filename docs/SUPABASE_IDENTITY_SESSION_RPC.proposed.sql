-- PROPOSAL ONLY — do not execute on the live project without separate Owner approval.
-- Narrow identity/session RPC boundary. This file intentionally excludes the
-- general compatibility bridge, RECOIN, application-state projections, and
-- all descendant/root/lineage writes.
--
-- Preconditions:
--   public.identities(id uuid, external_auth_id uuid, status text)
--   private.recursive_earth_auth_sessions from
--   docs/IDENTITY_SESSION_PERSISTENCE.proposed.sql
--
-- The application server MUST verify the Supabase access token with Auth
-- (getUser / verified claims) before calling the identity resolver. This RPC
-- accepts a verified Auth UUID; it is not a JWT verifier.
--
-- These SECURITY INVOKER wrappers check the PostgREST JWT role claim, use an
-- empty search_path, qualify all objects, and revoke default PUBLIC execution.
-- service_role receives only the three identity columns required for canonical
-- mapping/active-state checks plus CRUD-minimal access to the private session table.
-- No SECURITY DEFINER function is placed in the exposed public schema.

create or replace function public.re_recursive_earth_resolve_identity(
  p_external_auth_user_id uuid
)
returns uuid
language plpgsql
stable
security invoker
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
  select i.id into v_identity_id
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
security invoker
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
     or p_expires_at <= pg_catalog.clock_timestamp()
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
  if p_auth_provider = 'supabase' and p_external_auth_user_id is null then
    raise invalid_parameter_value using message = 'Supabase sessions require the verified Auth user UUID';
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
security invoker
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
security invoker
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
security invoker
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

-- The invoker functions need only these identity columns for lookup and active-state checks.
-- This is column-scoped SELECT, not a table-wide grant and grants no write access.
grant select (id, external_auth_id, status) on table public.identities to service_role;

-- Remove PostgreSQL's default PUBLIC EXECUTE grant on every RPC.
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

-- New Supabase-origin app sessions are independent: the temporary Supabase
-- password-login session is revoked with auth.admin.signOut(jwt, 'local') before
-- the Recursive Earth token is issued. external_auth_session_id is therefore
-- nullable for new records; the revoke-by-Auth-session RPC remains for legacy rows.
-- No raw bearer/refresh tokens, passwords, cookies, or JWTs are stored.
-- No DELETE function or DELETE privilege is provided.
-- The revoke-by-Auth-session RPC is retained for legacy session-linked rows;
-- it does not itself revoke an upstream Supabase refresh-token family. New
-- password-login flow revokes the temporary upstream session before issuing
-- a Recursive Earth app session. Supabase access JWTs can remain valid until exp.
--
-- Deployment order, only after separate Owner approval:
--   1. Apply IDENTITY_SESSION_PERSISTENCE.proposed.sql.
--   2. Apply this file.
--   3. Verify function grants, definitions, and table RLS.
--   4. Run disposable-project integration tests for RPC grants, session lifecycle,
--      and the upstream Auth password-login revocation flow.
-- Do not apply the general compatibility bridge as part of this narrow step.
