-- PROPOSAL ONLY — do not execute until the Owner reviews and approves it.
-- Additive bridge only. Does not modify existing Recursive Earth tables.

create table public.recursive_earth_sync_records (
  record_type text not null check (record_type in (
    'profile_projection',
    'sector',
    'reverse_engineering_case',
    'quantum_experiment_projection',
    'afekaye_session_projection',
    'platform_policy_projection'
  )),
  record_id text not null,
  identity_id uuid references public.identities(id) on delete restrict,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  schema_version integer not null default 1 check (schema_version > 0),
  record_version bigint not null default 1 check (record_version > 0),
  source_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (record_type, record_id)
);

create index recursive_earth_sync_records_identity_idx
  on public.recursive_earth_sync_records(identity_id);

alter table public.recursive_earth_sync_records enable row level security;

-- The bridge is accessed through the authenticated server using service_role.
-- No direct table privileges are granted to anon or authenticated clients.
revoke all on table public.recursive_earth_sync_records from public, anon, authenticated;
grant select, insert, update on public.recursive_earth_sync_records to service_role;

create table public.recursive_earth_sync_events (
  id uuid primary key,
  actor_identity_id uuid references public.identities(id) on delete restrict,
  actor_email text not null,
  event_type text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  resource_type text not null,
  resource_id text,
  outcome text not null constraint recursive_earth_sync_events_outcome_check
    check (outcome in ('allowed', 'denied', 'recorded')),
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz not null
);

create index recursive_earth_sync_events_occurred_idx
  on public.recursive_earth_sync_events(occurred_at desc);

create index recursive_earth_sync_events_actor_idx
  on public.recursive_earth_sync_events(actor_identity_id, occurred_at desc);

alter table public.recursive_earth_sync_events enable row level security;

-- Audit events are read/written only through the authenticated server.
revoke all on table public.recursive_earth_sync_events from public, anon, authenticated;
grant select, insert on public.recursive_earth_sync_events to service_role;

-- Resolve only the verified Auth UUID to its active internal identity UUID.
-- The function returns no profile fields and does not grant direct identities access.
create or replace function public.resolve_recursive_earth_sync_identity(
  p_external_auth_id uuid
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select i.id
  from public.identities as i
  where i.external_auth_id = p_external_auth_id
    and i.status = 'active'
$function$;

revoke all on function public.resolve_recursive_earth_sync_identity(uuid)
  from public, anon, authenticated;
grant execute on function public.resolve_recursive_earth_sync_identity(uuid)
  to service_role;

-- Schema readiness is evaluated by a narrowly scoped RPC because service_role
-- has no direct SELECT privilege on the existing canonical application tables.
-- It returns only the names of missing tables/columns, not row data.
create or replace function public.recursive_earth_sync_schema_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  contract record;
  missing_objects text[] := array[]::text[];
  missing_columns text[];
  rls_enabled boolean;
  contract_ok boolean;
  constraint_expression text;
  resolver_secure boolean;
  resolver_service_execute boolean;
  resolver_client_execute boolean;
begin
  for contract in
    select *
    from (values
      ('identities', array['id','external_auth_id','status']::text[]),
      ('app_owners', array['app_id','identity_id','ownership_level']::text[]),
      ('app_access', array['id','app_id','identity_id','access_level','permissions','status']::text[]),
      ('app_instances', array['id','parent_id','root_id','name','generation','status']::text[]),
      ('app_versions', array['id','app_id','version_number','generation','architecture','capabilities','behavior']::text[]),
      ('generation_lineage', array['id','parent_app_id','child_app_id','generation','creation_request_id','creation_method']::text[]),
      ('recursive_earth_root_registry', array['id','root_id','canonical_root_id','record_role','approved_by_identity_id']::text[]),
      ('experiments', array['id','app_id','experiment_type','configuration','observations','result','success']::text[]),
      ('reverse_engineering_operations', array['id','source_app_id','analyst_app_id','objective','discovered_structure','discovered_behavior','status']::text[]),
      ('intelligence_sessions', array['id','app_id','input_id','objective','analysis','status']::text[]),
      ('recursive_earth_sync_records', array['record_type','record_id','identity_id','payload','schema_version','record_version','source_updated_at']::text[]),
      ('recursive_earth_sync_events', array['id','actor_identity_id','actor_email','event_type','severity','resource_type','resource_id','outcome','details','occurred_at']::text[])
    ) as required(table_name, required_columns)
  loop
    if pg_catalog.to_regclass('public.' || contract.table_name) is null then
      missing_objects := pg_catalog.array_append(missing_objects, contract.table_name);
    else
      select pg_catalog.array_agg(required.col)
        into missing_columns
      from pg_catalog.unnest(contract.required_columns) as required(col)
      where not exists (
        select 1
        from information_schema.columns as c
        where c.table_schema = 'public'
          and c.table_name = contract.table_name
          and c.column_name = required.col
      );

      if missing_columns is not null then
        missing_objects := pg_catalog.array_append(
          missing_objects,
          contract.table_name || '.' || pg_catalog.array_to_string(missing_columns, ',')
        );
      end if;
      missing_columns := null;
    end if;
  end loop;

  if pg_catalog.to_regprocedure('public.resolve_recursive_earth_sync_identity(uuid)') is null then
    missing_objects := pg_catalog.array_append(
      missing_objects,
      'resolve_recursive_earth_sync_identity(uuid)'
    );
  end if;

  -- Security posture is part of readiness, not an assumption based on columns.
  if pg_catalog.to_regclass('public.recursive_earth_sync_records') is not null then
    select c.relrowsecurity into rls_enabled
    from pg_catalog.pg_class as c
    where c.oid = pg_catalog.to_regclass('public.recursive_earth_sync_records');
    if not coalesce(rls_enabled, false) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_records:RLS_NOT_ENABLED');
    end if;

    select exists (
      select 1 from pg_catalog.pg_constraint as c
      where c.conrelid = pg_catalog.to_regclass('public.recursive_earth_sync_records')
        and c.contype = 'p'
        and pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (record_type, record_id)'
        and c.convalidated
    ) into contract_ok;
    if not coalesce(contract_ok, false) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_records:PRIMARY_KEY_MISMATCH');
    end if;

    -- Verify actual CHECK expressions, not merely constraint names. PostgreSQL
    -- normalizes IN lists to = ANY (ARRAY[...]); a same-name CHECK (true) must fail.
    for contract in
      select * from (values
        ('record_type', '(record_type = ANY (ARRAY[''profile_projection''::text, ''sector''::text, ''reverse_engineering_case''::text, ''quantum_experiment_projection''::text, ''afekaye_session_projection''::text, ''platform_policy_projection''::text]))'),
        ('payload', '(jsonb_typeof(payload) = ''object''::text)'),
        ('schema_version', '(schema_version > 0)'),
        ('record_version', '(record_version > 0)')
      ) as required(column_name, expected_expression)
    loop
      select exists (
        select 1 from pg_catalog.pg_constraint as c
        where c.conrelid = pg_catalog.to_regclass('public.recursive_earth_sync_records')
          and c.contype = 'c' and c.convalidated
          and pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.pg_get_expr(c.conbin, c.conrelid)), '[[:space:]]+', '', 'g')
            = pg_catalog.regexp_replace(pg_catalog.lower(contract.expected_expression), '[[:space:]]+', '', 'g')
      ) into contract_ok;
      if not coalesce(contract_ok, false) then
        missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_records:' || pg_catalog.upper(contract.column_name) || '_CHECK_MISSING_OR_MISMATCHED');
      end if;
    end loop;

    if not (
      pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'SELECT')
      and pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'INSERT')
      and pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'UPDATE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'DELETE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'TRUNCATE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'REFERENCES')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_records', 'TRIGGER')
    ) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_records:SERVICE_ROLE_GRANTS_MISMATCH');
    end if;

    if pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'SELECT')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'INSERT')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'UPDATE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'DELETE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'TRUNCATE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'REFERENCES')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_records', 'TRIGGER')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'SELECT')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'INSERT')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'UPDATE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'DELETE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'TRUNCATE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'REFERENCES')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_records', 'TRIGGER') then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_records:CLIENT_PRIVILEGE_PRESENT');
    end if;
  end if;

  if pg_catalog.to_regclass('public.recursive_earth_sync_events') is not null then
    select c.relrowsecurity into rls_enabled
    from pg_catalog.pg_class as c
    where c.oid = pg_catalog.to_regclass('public.recursive_earth_sync_events');
    if not coalesce(rls_enabled, false) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_events:RLS_NOT_ENABLED');
    end if;

    select exists (
      select 1 from pg_catalog.pg_constraint as c
      where c.conrelid = pg_catalog.to_regclass('public.recursive_earth_sync_events')
        and c.contype = 'p'
        and pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (id)'
        and c.convalidated
    ) into contract_ok;
    if not coalesce(contract_ok, false) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_events:PRIMARY_KEY_MISMATCH');
    end if;

    -- Verify severity, outcome and details expressions as well as validation state.
    for contract in
      select * from (values
        ('severity', '(severity = ANY (ARRAY[''info''::text, ''warning''::text, ''critical''::text]))'),
        ('outcome', '(outcome = ANY (ARRAY[''allowed''::text, ''denied''::text, ''recorded''::text]))'),
        ('details', '(jsonb_typeof(details) = ''object''::text)')
      ) as required(column_name, expected_expression)
    loop
      select exists (
        select 1 from pg_catalog.pg_constraint as c
        where c.conrelid = pg_catalog.to_regclass('public.recursive_earth_sync_events')
          and c.contype = 'c' and c.convalidated
          and pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.pg_get_expr(c.conbin, c.conrelid)), '[[:space:]]+', '', 'g')
            = pg_catalog.regexp_replace(pg_catalog.lower(contract.expected_expression), '[[:space:]]+', '', 'g')
      ) into contract_ok;
      if not coalesce(contract_ok, false) then
        missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_events:' || pg_catalog.upper(contract.column_name) || '_CHECK_MISSING_OR_MISMATCHED');
      end if;
    end loop;

    if not (
      pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'SELECT')
      and pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'INSERT')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'UPDATE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'DELETE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'TRUNCATE')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'REFERENCES')
      and not pg_catalog.has_table_privilege('service_role', 'public.recursive_earth_sync_events', 'TRIGGER')
    ) then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_events:SERVICE_ROLE_GRANTS_MISMATCH');
    end if;

    if pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'SELECT')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'INSERT')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'UPDATE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'DELETE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'TRUNCATE')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'REFERENCES')
      or pg_catalog.has_table_privilege('anon', 'public.recursive_earth_sync_events', 'TRIGGER')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'SELECT')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'INSERT')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'UPDATE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'DELETE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'TRUNCATE')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'REFERENCES')
      or pg_catalog.has_table_privilege('authenticated', 'public.recursive_earth_sync_events', 'TRIGGER') then
      missing_objects := pg_catalog.array_append(missing_objects, 'recursive_earth_sync_events:CLIENT_PRIVILEGE_PRESENT');
    end if;
  end if;

  if pg_catalog.to_regprocedure('public.resolve_recursive_earth_sync_identity(uuid)') is not null then
    select p.prosecdef and coalesce(p.proconfig @> array['search_path=""'], false)
      into resolver_secure
    from pg_catalog.pg_proc as p
    where p.oid = pg_catalog.to_regprocedure('public.resolve_recursive_earth_sync_identity(uuid)');
    if not coalesce(resolver_secure, false) then
      missing_objects := pg_catalog.array_append(missing_objects, 'resolve_recursive_earth_sync_identity:SECURITY_DEFINER_OR_EMPTY_SEARCH_PATH_MISMATCH');
    end if;

    resolver_service_execute := pg_catalog.has_function_privilege(
      'service_role', 'public.resolve_recursive_earth_sync_identity(uuid)', 'EXECUTE'
    );
    resolver_client_execute :=
      pg_catalog.has_function_privilege('anon', 'public.resolve_recursive_earth_sync_identity(uuid)', 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', 'public.resolve_recursive_earth_sync_identity(uuid)', 'EXECUTE');
    if not coalesce(resolver_service_execute, false) or coalesce(resolver_client_execute, true) then
      missing_objects := pg_catalog.array_append(missing_objects, 'resolve_recursive_earth_sync_identity:EXECUTE_GRANTS_MISMATCH');
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'ready', pg_catalog.cardinality(missing_objects) = 0,
    'missing', pg_catalog.to_jsonb(missing_objects)
  );
end
$function$;

revoke all on function public.recursive_earth_sync_schema_status()
  from public, anon, authenticated;
grant execute on function public.recursive_earth_sync_schema_status()
  to service_role;

-- Intentionally no UPDATE or DELETE grants/policies for audit events.
-- Intentionally no grants to anon.
-- The server adapter must resolve identity_id from verified Auth UUID via
-- identities.external_auth_id; never use auth.uid() as identities.id.
-- Descendant records are intentionally excluded from record_type.
