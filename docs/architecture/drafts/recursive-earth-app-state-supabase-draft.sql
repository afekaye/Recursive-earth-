-- DRAFT ONLY — do not execute against production without Owner review.
-- Public-schema RPC wrappers are service-role-only; underlying tables remain in
-- the unexposed recursive_earth_private schema. Functions use SECURITY INVOKER.
-- Additive objects only. Existing RECOIN objects, public tables, re_descendants,
-- and protected root records are intentionally untouched.
-- Run only after verifying the schema exists and the target project is correct.

create table if not exists recursive_earth_private.app_state_snapshots (
  installation_id uuid primary key,
  revision bigint not null default 0 check (revision >= 0),
  schema_version integer not null default 1 check (schema_version = 1),
  encrypted_envelope jsonb,
  envelope_sha256 text,
  last_mutation_id uuid,
  actor_local_id text,
  actor_email text,
  action text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (revision = 0 and encrypted_envelope is null and envelope_sha256 is null)
    or
    (revision > 0 and encrypted_envelope is not null
      and envelope_sha256 is not null
      and envelope_sha256 ~ '^[0-9a-f]{64}
  ),
  check (encrypted_envelope is null or pg_column_size(encrypted_envelope) <= 8388608)
);

create table if not exists recursive_earth_private.app_state_mutations (
  installation_id uuid not null,
  mutation_id uuid not null,
  resulting_revision bigint not null check (resulting_revision > 0),
  envelope_sha256 text not null check (envelope_sha256 ~ '^[0-9a-f]{64}$'),
  actor_local_id text not null,
  actor_email text not null,
  action text not null,
  committed_at timestamptz not null default now(),
  primary key (installation_id, mutation_id)
);

alter table recursive_earth_private.app_state_snapshots enable row level security;
alter table recursive_earth_private.app_state_mutations enable row level security;

revoke all on recursive_earth_private.app_state_snapshots from public, anon, authenticated;
revoke all on recursive_earth_private.app_state_mutations from public, anon, authenticated;
grant usage on schema recursive_earth_private to service_role;
grant select, insert, update on recursive_earth_private.app_state_snapshots to service_role;
grant select, insert on recursive_earth_private.app_state_mutations to service_role;

create or replace function public.read_recursive_earth_app_state_snapshot(
  p_installation_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
begin
  if p_installation_id is null then
    raise exception 'installation_id_required' using errcode = '22023';
  end if;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id;

  if not found or v_row.revision = 0 then
    return jsonb_build_object(
      'exists', false, 'revision', 0, 'schema_version', 1,
      'envelope', null, 'envelope_sha256', null, 'updated_at', null
    );
  end if;

  return jsonb_build_object(
    'exists', true,
    'revision', v_row.revision,
    'schema_version', v_row.schema_version,
    'envelope', v_row.encrypted_envelope,
    'envelope_sha256', v_row.envelope_sha256,
    'updated_at', v_row.updated_at
  );
end;
$function$;

create or replace function public.commit_recursive_earth_app_state_snapshot(
  p_installation_id uuid,
  p_expected_revision bigint,
  p_mutation_id uuid,
  p_envelope jsonb,
  p_envelope_sha256 text,
  p_actor_local_id text,
  p_actor_email text,
  p_action text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
  v_existing recursive_earth_private.app_state_mutations%rowtype;
  v_next_revision bigint;
begin
  if p_installation_id is null or p_mutation_id is null
     or p_expected_revision is null or p_expected_revision < 0
     or p_envelope is null or jsonb_typeof(p_envelope) <> 'object'
     or pg_column_size(p_envelope) > 8388608
     or p_envelope_sha256 is null
     or p_envelope_sha256 !~ '^[0-9a-f]{64}
     or coalesce(length(trim(p_actor_local_id)), 0) = 0
     or coalesce(length(trim(p_actor_email)), 0) = 0
     or coalesce(length(trim(p_action)), 0) = 0
     or length(p_actor_local_id) > 128
     or length(p_actor_email) > 320
     or length(p_action) > 120 then
    raise exception 'invalid_app_state_commit' using errcode = '22023';
  end if;

  -- Ensure a row exists, then serialize all writers for this installation.
  insert into recursive_earth_private.app_state_snapshots (installation_id)
  values (p_installation_id)
  on conflict (installation_id) do nothing;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id
  for update;

  select * into v_existing
  from recursive_earth_private.app_state_mutations
  where installation_id = p_installation_id
    and mutation_id = p_mutation_id;

  if found then
    if v_existing.envelope_sha256 = p_envelope_sha256 then
      return jsonb_build_object(
        'ok', true, 'duplicate', true,
        'revision', v_existing.resulting_revision
      );
    end if;
    return jsonb_build_object(
      'ok', false, 'conflict', false,
      'reason', 'mutation_id_reused_with_different_payload',
      'current_revision', v_row.revision
    );
  end if;

  if v_row.revision <> p_expected_revision then
    return jsonb_build_object(
      'ok', false, 'conflict', true,
      'reason', 'revision_conflict',
      'current_revision', v_row.revision
    );
  end if;

  v_next_revision := v_row.revision + 1;

  update recursive_earth_private.app_state_snapshots
  set revision = v_next_revision,
      schema_version = 1,
      encrypted_envelope = p_envelope,
      envelope_sha256 = p_envelope_sha256,
      last_mutation_id = p_mutation_id,
      actor_local_id = p_actor_local_id,
      actor_email = p_actor_email,
      action = p_action,
      updated_at = now()
  where installation_id = p_installation_id;

  insert into recursive_earth_private.app_state_mutations (
    installation_id, mutation_id, resulting_revision,
    envelope_sha256, actor_local_id, actor_email, action
  ) values (
    p_installation_id, p_mutation_id, v_next_revision,
    p_envelope_sha256, p_actor_local_id, p_actor_email, p_action
  );

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'revision', v_next_revision
  );
end;
$function$;

revoke all on function public.read_recursive_earth_app_state_snapshot(uuid)
  from public, anon, authenticated;
revoke all on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_recursive_earth_app_state_snapshot(uuid)
  to service_role;
grant execute on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) to service_role;
)
  ),
  check (encrypted_envelope is null or pg_column_size(encrypted_envelope) <= 8388608)
);

create table if not exists recursive_earth_private.app_state_mutations (
  installation_id uuid not null,
  mutation_id uuid not null,
  resulting_revision bigint not null check (resulting_revision > 0),
  envelope_sha256 text not null check (envelope_sha256 ~ '^[0-9a-f]{64}$'),
  actor_local_id text not null,
  actor_email text not null,
  action text not null,
  committed_at timestamptz not null default now(),
  primary key (installation_id, mutation_id)
);

alter table recursive_earth_private.app_state_snapshots enable row level security;
alter table recursive_earth_private.app_state_mutations enable row level security;

revoke all on recursive_earth_private.app_state_snapshots from public, anon, authenticated;
revoke all on recursive_earth_private.app_state_mutations from public, anon, authenticated;
grant usage on schema recursive_earth_private to service_role;
grant select, insert, update on recursive_earth_private.app_state_snapshots to service_role;
grant select, insert on recursive_earth_private.app_state_mutations to service_role;

create or replace function public.read_recursive_earth_app_state_snapshot(
  p_installation_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
begin
  if p_installation_id is null then
    raise exception 'installation_id_required' using errcode = '22023';
  end if;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id;

  if not found or v_row.revision = 0 then
    return jsonb_build_object(
      'exists', false, 'revision', 0, 'schema_version', 1,
      'envelope', null, 'envelope_sha256', null, 'updated_at', null
    );
  end if;

  return jsonb_build_object(
    'exists', true,
    'revision', v_row.revision,
    'schema_version', v_row.schema_version,
    'envelope', v_row.encrypted_envelope,
    'envelope_sha256', v_row.envelope_sha256,
    'updated_at', v_row.updated_at
  );
end;
$function$;

create or replace function public.commit_recursive_earth_app_state_snapshot(
  p_installation_id uuid,
  p_expected_revision bigint,
  p_mutation_id uuid,
  p_envelope jsonb,
  p_envelope_sha256 text,
  p_actor_local_id text,
  p_actor_email text,
  p_action text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
  v_existing recursive_earth_private.app_state_mutations%rowtype;
  v_next_revision bigint;
begin
  if p_installation_id is null or p_mutation_id is null
     or p_expected_revision is null or p_expected_revision < 0
     or p_envelope is null or jsonb_typeof(p_envelope) <> 'object'
     or pg_column_size(p_envelope) > 8388608
     or p_envelope_sha256 !~ '^[0-9a-f]{64}$'
     or coalesce(length(trim(p_actor_local_id)), 0) = 0
     or coalesce(length(trim(p_actor_email)), 0) = 0
     or coalesce(length(trim(p_action)), 0) = 0
     or length(p_actor_local_id) > 128
     or length(p_actor_email) > 320
     or length(p_action) > 120 then
    raise exception 'invalid_app_state_commit' using errcode = '22023';
  end if;

  -- Ensure a row exists, then serialize all writers for this installation.
  insert into recursive_earth_private.app_state_snapshots (installation_id)
  values (p_installation_id)
  on conflict (installation_id) do nothing;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id
  for update;

  select * into v_existing
  from recursive_earth_private.app_state_mutations
  where installation_id = p_installation_id
    and mutation_id = p_mutation_id;

  if found then
    if v_existing.envelope_sha256 = p_envelope_sha256 then
      return jsonb_build_object(
        'ok', true, 'duplicate', true,
        'revision', v_existing.resulting_revision
      );
    end if;
    return jsonb_build_object(
      'ok', false, 'conflict', false,
      'reason', 'mutation_id_reused_with_different_payload',
      'current_revision', v_row.revision
    );
  end if;

  if v_row.revision <> p_expected_revision then
    return jsonb_build_object(
      'ok', false, 'conflict', true,
      'reason', 'revision_conflict',
      'current_revision', v_row.revision
    );
  end if;

  v_next_revision := v_row.revision + 1;

  update recursive_earth_private.app_state_snapshots
  set revision = v_next_revision,
      schema_version = 1,
      encrypted_envelope = p_envelope,
      envelope_sha256 = p_envelope_sha256,
      last_mutation_id = p_mutation_id,
      actor_local_id = p_actor_local_id,
      actor_email = p_actor_email,
      action = p_action,
      updated_at = now()
  where installation_id = p_installation_id;

  insert into recursive_earth_private.app_state_mutations (
    installation_id, mutation_id, resulting_revision,
    envelope_sha256, actor_local_id, actor_email, action
  ) values (
    p_installation_id, p_mutation_id, v_next_revision,
    p_envelope_sha256, p_actor_local_id, p_actor_email, p_action
  );

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'revision', v_next_revision
  );
end;
$function$;

revoke all on function public.read_recursive_earth_app_state_snapshot(uuid)
  from public, anon, authenticated;
revoke all on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_recursive_earth_app_state_snapshot(uuid)
  to service_role;
grant execute on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) to service_role;

     or coalesce(length(trim(p_actor_local_id)), 0) = 0
     or coalesce(length(trim(p_actor_email)), 0) = 0
     or coalesce(length(trim(p_action)), 0) = 0
     or length(p_actor_local_id) > 128
     or length(p_actor_email) > 320
     or length(p_action) > 120 then
    raise exception 'invalid_app_state_commit' using errcode = '22023';
  end if;

  -- Ensure a row exists, then serialize all writers for this installation.
  insert into recursive_earth_private.app_state_snapshots (installation_id)
  values (p_installation_id)
  on conflict (installation_id) do nothing;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id
  for update;

  select * into v_existing
  from recursive_earth_private.app_state_mutations
  where installation_id = p_installation_id
    and mutation_id = p_mutation_id;

  if found then
    if v_existing.envelope_sha256 = p_envelope_sha256 then
      return jsonb_build_object(
        'ok', true, 'duplicate', true,
        'revision', v_existing.resulting_revision
      );
    end if;
    return jsonb_build_object(
      'ok', false, 'conflict', false,
      'reason', 'mutation_id_reused_with_different_payload',
      'current_revision', v_row.revision
    );
  end if;

  if v_row.revision <> p_expected_revision then
    return jsonb_build_object(
      'ok', false, 'conflict', true,
      'reason', 'revision_conflict',
      'current_revision', v_row.revision
    );
  end if;

  v_next_revision := v_row.revision + 1;

  update recursive_earth_private.app_state_snapshots
  set revision = v_next_revision,
      schema_version = 1,
      encrypted_envelope = p_envelope,
      envelope_sha256 = p_envelope_sha256,
      last_mutation_id = p_mutation_id,
      actor_local_id = p_actor_local_id,
      actor_email = p_actor_email,
      action = p_action,
      updated_at = now()
  where installation_id = p_installation_id;

  insert into recursive_earth_private.app_state_mutations (
    installation_id, mutation_id, resulting_revision,
    envelope_sha256, actor_local_id, actor_email, action
  ) values (
    p_installation_id, p_mutation_id, v_next_revision,
    p_envelope_sha256, p_actor_local_id, p_actor_email, p_action
  );

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'revision', v_next_revision
  );
end;
$function$;

revoke all on function public.read_recursive_earth_app_state_snapshot(uuid)
  from public, anon, authenticated;
revoke all on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_recursive_earth_app_state_snapshot(uuid)
  to service_role;
grant execute on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) to service_role;
)
  ),
  check (encrypted_envelope is null or pg_column_size(encrypted_envelope) <= 8388608)
);

create table if not exists recursive_earth_private.app_state_mutations (
  installation_id uuid not null,
  mutation_id uuid not null,
  resulting_revision bigint not null check (resulting_revision > 0),
  envelope_sha256 text not null check (envelope_sha256 ~ '^[0-9a-f]{64}$'),
  actor_local_id text not null,
  actor_email text not null,
  action text not null,
  committed_at timestamptz not null default now(),
  primary key (installation_id, mutation_id)
);

alter table recursive_earth_private.app_state_snapshots enable row level security;
alter table recursive_earth_private.app_state_mutations enable row level security;

revoke all on recursive_earth_private.app_state_snapshots from public, anon, authenticated;
revoke all on recursive_earth_private.app_state_mutations from public, anon, authenticated;
grant usage on schema recursive_earth_private to service_role;
grant select, insert, update on recursive_earth_private.app_state_snapshots to service_role;
grant select, insert on recursive_earth_private.app_state_mutations to service_role;

create or replace function public.read_recursive_earth_app_state_snapshot(
  p_installation_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
begin
  if p_installation_id is null then
    raise exception 'installation_id_required' using errcode = '22023';
  end if;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id;

  if not found or v_row.revision = 0 then
    return jsonb_build_object(
      'exists', false, 'revision', 0, 'schema_version', 1,
      'envelope', null, 'envelope_sha256', null, 'updated_at', null
    );
  end if;

  return jsonb_build_object(
    'exists', true,
    'revision', v_row.revision,
    'schema_version', v_row.schema_version,
    'envelope', v_row.encrypted_envelope,
    'envelope_sha256', v_row.envelope_sha256,
    'updated_at', v_row.updated_at
  );
end;
$function$;

create or replace function public.commit_recursive_earth_app_state_snapshot(
  p_installation_id uuid,
  p_expected_revision bigint,
  p_mutation_id uuid,
  p_envelope jsonb,
  p_envelope_sha256 text,
  p_actor_local_id text,
  p_actor_email text,
  p_action text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_row recursive_earth_private.app_state_snapshots%rowtype;
  v_existing recursive_earth_private.app_state_mutations%rowtype;
  v_next_revision bigint;
begin
  if p_installation_id is null or p_mutation_id is null
     or p_expected_revision is null or p_expected_revision < 0
     or p_envelope is null or jsonb_typeof(p_envelope) <> 'object'
     or pg_column_size(p_envelope) > 8388608
     or p_envelope_sha256 !~ '^[0-9a-f]{64}$'
     or coalesce(length(trim(p_actor_local_id)), 0) = 0
     or coalesce(length(trim(p_actor_email)), 0) = 0
     or coalesce(length(trim(p_action)), 0) = 0
     or length(p_actor_local_id) > 128
     or length(p_actor_email) > 320
     or length(p_action) > 120 then
    raise exception 'invalid_app_state_commit' using errcode = '22023';
  end if;

  -- Ensure a row exists, then serialize all writers for this installation.
  insert into recursive_earth_private.app_state_snapshots (installation_id)
  values (p_installation_id)
  on conflict (installation_id) do nothing;

  select * into v_row
  from recursive_earth_private.app_state_snapshots
  where installation_id = p_installation_id
  for update;

  select * into v_existing
  from recursive_earth_private.app_state_mutations
  where installation_id = p_installation_id
    and mutation_id = p_mutation_id;

  if found then
    if v_existing.envelope_sha256 = p_envelope_sha256 then
      return jsonb_build_object(
        'ok', true, 'duplicate', true,
        'revision', v_existing.resulting_revision
      );
    end if;
    return jsonb_build_object(
      'ok', false, 'conflict', false,
      'reason', 'mutation_id_reused_with_different_payload',
      'current_revision', v_row.revision
    );
  end if;

  if v_row.revision <> p_expected_revision then
    return jsonb_build_object(
      'ok', false, 'conflict', true,
      'reason', 'revision_conflict',
      'current_revision', v_row.revision
    );
  end if;

  v_next_revision := v_row.revision + 1;

  update recursive_earth_private.app_state_snapshots
  set revision = v_next_revision,
      schema_version = 1,
      encrypted_envelope = p_envelope,
      envelope_sha256 = p_envelope_sha256,
      last_mutation_id = p_mutation_id,
      actor_local_id = p_actor_local_id,
      actor_email = p_actor_email,
      action = p_action,
      updated_at = now()
  where installation_id = p_installation_id;

  insert into recursive_earth_private.app_state_mutations (
    installation_id, mutation_id, resulting_revision,
    envelope_sha256, actor_local_id, actor_email, action
  ) values (
    p_installation_id, p_mutation_id, v_next_revision,
    p_envelope_sha256, p_actor_local_id, p_actor_email, p_action
  );

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'revision', v_next_revision
  );
end;
$function$;

revoke all on function public.read_recursive_earth_app_state_snapshot(uuid)
  from public, anon, authenticated;
revoke all on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_recursive_earth_app_state_snapshot(uuid)
  to service_role;
grant execute on function public.commit_recursive_earth_app_state_snapshot(
  uuid, bigint, uuid, jsonb, text, text, text, text
) to service_role;
