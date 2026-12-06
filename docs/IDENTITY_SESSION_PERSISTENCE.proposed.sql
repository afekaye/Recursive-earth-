-- PROPOSAL ONLY — do not execute until separately reviewed and approved.
-- Dedicated authentication-session persistence. This is NOT an application-state
-- projection and must never be exposed to browser/anon/authenticated roles.
-- Additive only: does not alter identities, app_owners, app_access, app_instances,
-- generation_lineage, recursive_earth_root_registry, or re_descendants.

create schema if not exists private;
grant usage on schema private to service_role;

create table if not exists private.recursive_earth_auth_sessions (
  id uuid primary key,
  identity_id uuid not null
    references public.identities(id) on delete restrict,
  auth_provider text not null
    check (auth_provider in ('local', 'supabase')),
  external_auth_user_id uuid,
  external_auth_session_id uuid,
  token_sha256 text not null unique
    check (token_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint recursive_earth_auth_sessions_expiry_check
    check (expires_at > issued_at),
  constraint recursive_earth_auth_sessions_provider_identity_check
    check (
      (auth_provider = 'local' and external_auth_user_id is null and external_auth_session_id is null)
      or
      (auth_provider = 'supabase' and external_auth_user_id is not null)
    )
);

create index if not exists recursive_earth_auth_sessions_identity_idx
  on private.recursive_earth_auth_sessions(identity_id, issued_at desc);

create index if not exists recursive_earth_auth_sessions_external_session_idx
  on private.recursive_earth_auth_sessions(external_auth_session_id)
  where external_auth_session_id is not null;

create index if not exists recursive_earth_auth_sessions_active_expiry_idx
  on private.recursive_earth_auth_sessions(expires_at)
  where revoked_at is null;

alter table private.recursive_earth_auth_sessions enable row level security;

-- Service-role server access only. No browser, anon, or authenticated grants.
revoke all on table private.recursive_earth_auth_sessions
  from public, anon, authenticated;
grant select, insert, update on table private.recursive_earth_auth_sessions
  to service_role;

-- Supabase Auth is a credential-verification provider only: the temporary Auth
-- session is revoked before a Recursive Earth app session is issued. Therefore
-- external_auth_session_id is nullable for new Supabase-origin app sessions;
-- it remains available for legacy/session-linked records during migration.
-- No raw access tokens, refresh tokens, passwords, or session cookies are stored.
-- Token hashes are fingerprints for matching the exact bearer token; all access
-- decisions still require verified signature/Auth token, canonical identity,
-- unexpired record, and revoked_at IS NULL.
-- No DELETE privilege is granted: revocation is append-preserving.
