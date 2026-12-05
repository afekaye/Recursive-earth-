-- Recursive Earth RECOIN transactional cloud snapshot.
-- Additive draft migration. Do not apply to production without a separate Owner go-live approval.
-- Existing canonical identities, app instances, root registry, descendants, and balances are untouched.

create schema if not exists recursive_earth_private;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to service_role;
revoke all on schema recursive_earth_private from public, anon, authenticated;
grant usage on schema recursive_earth_private to service_role;

create table recursive_earth_private.recoin_sync_state (
  scope_id text primary key check (scope_id = 'global'),
  schema_version integer not null default 1 check (schema_version = 1),
  revision bigint not null check (revision >= 1),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  last_mutation_id uuid not null,
  updated_at timestamptz not null default pg_catalog.now()
);

create table recursive_earth_private.recoin_sync_mutations (
  mutation_id uuid primary key,
  actor_local_id text not null check (pg_catalog.length(pg_catalog.btrim(actor_local_id)) > 0),
  actor_email text not null check (pg_catalog.length(pg_catalog.btrim(actor_email)) > 0),
  action text not null check (pg_catalog.length(pg_catalog.btrim(action)) > 0),
  snapshot_hash text not null check (snapshot_hash ~ '^[0-9a-f]{64}$'),
  committed_revision bigint not null check (committed_revision >= 1),
  created_at timestamptz not null default pg_catalog.now()
);

create index recoin_sync_mutations_created_idx
  on recursive_earth_private.recoin_sync_mutations (created_at desc);

alter table recursive_earth_private.recoin_sync_state enable row level security;
alter table recursive_earth_private.recoin_sync_mutations enable row level security;

revoke all on table recursive_earth_private.recoin_sync_state
  from public, anon, authenticated;
revoke all on table recursive_earth_private.recoin_sync_mutations
  from public, anon, authenticated;
grant select, insert, update on table recursive_earth_private.recoin_sync_state
  to service_role;
grant select, insert on table recursive_earth_private.recoin_sync_mutations
  to service_role;

comment on table recursive_earth_private.recoin_sync_state is
  'Single authoritative RECOIN domain snapshot. Access is server-only through restricted RPCs; no client direct access.';
comment on table recursive_earth_private.recoin_sync_mutations is
  'Append-only idempotency journal for committed RECOIN snapshots.';

create or replace function public.read_recursive_earth_recoin_snapshot()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $function$
  select pg_catalog.jsonb_build_object(
    'exists', true,
    'schema_version', s.schema_version,
    'revision', s.revision,
    'snapshot', s.snapshot,
    'updated_at', s.updated_at
  )
  from recursive_earth_private.recoin_sync_state as s
  where s.scope_id = 'global'
  union all
  select pg_catalog.jsonb_build_object(
    'exists', false,
    'schema_version', 1,
    'revision', 0,
    'snapshot', null,
    'updated_at', null
  )
  where not exists (
    select 1 from recursive_earth_private.recoin_sync_state where scope_id = 'global'
  )
  limit 1;
$function$;

create or replace function public.commit_recursive_earth_recoin_snapshot(
  p_expected_revision bigint,
  p_mutation_id uuid,
  p_snapshot jsonb,
  p_actor_local_id text,
  p_actor_email text,
  p_action text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  current_revision bigint;
  current_mutation_id uuid;
  next_revision bigint;
  existing_hash text;
  existing_revision bigint;
  snapshot_hash text;
begin
  if p_expected_revision is null or p_expected_revision < 0
     or p_mutation_id is null
     or p_snapshot is null
     or pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     or pg_catalog.octet_length(p_snapshot::text) > 8388608
     or p_actor_local_id is null or pg_catalog.length(pg_catalog.btrim(p_actor_local_id)) = 0
     or p_actor_email is null or pg_catalog.length(pg_catalog.btrim(p_actor_email)) = 0
     or p_action is null or pg_catalog.length(pg_catalog.btrim(p_action)) = 0 then
    raise exception using errcode = '22023', message = 'Invalid RECOIN snapshot commit arguments';
  end if;

  snapshot_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to(
        p_snapshot::text || E'\\n' || p_actor_local_id || E'\\n' || p_actor_email || E'\\n' || p_action,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  -- Idempotency is checked before revision conflict so a retry after a lost
  -- response returns the original committed revision, never a second commit.
  select m.snapshot_hash, m.committed_revision
    into existing_hash, existing_revision
  from recursive_earth_private.recoin_sync_mutations as m
  where m.mutation_id = p_mutation_id;

  if found then
    if existing_hash = snapshot_hash then
      return pg_catalog.jsonb_build_object(
        'ok', true, 'duplicate', true, 'revision', existing_revision
      );
    end if;
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'idempotency_key_reused'
    );
  end if;

  -- Create the singleton row only for the first explicit Owner bootstrap.
  if p_expected_revision = 0 and p_action <> 'owner_bootstrap' then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'owner_bootstrap_required'
    );
  end if;
  if p_expected_revision > 0 and p_action = 'owner_bootstrap' then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'snapshot_already_initialized'
    );
  end if;

  if p_expected_revision = 0 then
    insert into recursive_earth_private.recoin_sync_state
      (scope_id, schema_version, revision, snapshot, last_mutation_id)
    values ('global', 1, 1, p_snapshot, p_mutation_id)
    on conflict (scope_id) do nothing;
  end if;

  select s.revision, s.last_mutation_id into current_revision, current_mutation_id
  from recursive_earth_private.recoin_sync_state as s
  where s.scope_id = 'global'
  for update;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'snapshot_not_initialized'
    );
  end if;

  -- The first insert above is already the committed revision 1.
  if p_expected_revision = 0 and current_revision = 1 and current_mutation_id = p_mutation_id then
    insert into recursive_earth_private.recoin_sync_mutations
      (mutation_id, actor_local_id, actor_email, action, snapshot_hash, committed_revision)
    values (p_mutation_id, p_actor_local_id, p_actor_email, p_action, snapshot_hash, 1)
    on conflict (mutation_id) do nothing;

    return pg_catalog.jsonb_build_object(
      'ok', true, 'duplicate', false, 'revision', 1
    );
  end if;

  if p_expected_revision = 0 and current_revision = 1 then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'snapshot_already_initialized',
      'current_revision', current_revision
    );
  end if;

  if current_revision <> p_expected_revision then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'revision_mismatch',
      'current_revision', current_revision
    );
  end if;

  next_revision := current_revision + 1;

  update recursive_earth_private.recoin_sync_state
  set schema_version = 1,
      revision = next_revision,
      snapshot = p_snapshot,
      last_mutation_id = p_mutation_id,
      updated_at = pg_catalog.now()
  where scope_id = 'global'
    and revision = p_expected_revision;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'conflict', true, 'reason', 'compare_and_swap_failed'
    );
  end if;

  insert into recursive_earth_private.recoin_sync_mutations
    (mutation_id, actor_local_id, actor_email, action, snapshot_hash, committed_revision)
  values (p_mutation_id, p_actor_local_id, p_actor_email, p_action, snapshot_hash, next_revision);

  return pg_catalog.jsonb_build_object(
    'ok', true, 'duplicate', false, 'revision', next_revision
  );
end
$function$;

revoke all on function public.read_recursive_earth_recoin_snapshot()
  from public, anon, authenticated;
revoke all on function public.commit_recursive_earth_recoin_snapshot(bigint, uuid, jsonb, text, text, text)
  from public, anon, authenticated;
grant execute on function public.read_recursive_earth_recoin_snapshot()
  to service_role;
grant execute on function public.commit_recursive_earth_recoin_snapshot(bigint, uuid, jsonb, text, text, text)
  to service_role;

-- This migration does not seed the singleton snapshot. The first snapshot must
-- be initialized explicitly from the existing Owner-controlled local state.
-- It does not touch identities, app_owners, app_instances, root registry,
-- generation_lineage, re_descendants, existing wallets, or existing ledgers.
