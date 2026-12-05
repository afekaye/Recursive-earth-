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

create policy "recursive earth owner reads sync records"
  on public.recursive_earth_sync_records
  for select to authenticated
  using (public.is_recursive_earth_owner());

create policy "recursive earth owner inserts sync records"
  on public.recursive_earth_sync_records
  for insert to authenticated
  with check (public.is_recursive_earth_owner());

create policy "recursive earth owner updates sync records"
  on public.recursive_earth_sync_records
  for update to authenticated
  using (public.is_recursive_earth_owner())
  with check (public.is_recursive_earth_owner());

grant select, insert, update on public.recursive_earth_sync_records to authenticated;
grant select, insert, update, delete on public.recursive_earth_sync_records to service_role;

create table public.recursive_earth_sync_events (
  id uuid primary key,
  actor_identity_id uuid references public.identities(id) on delete restrict,
  actor_email text not null,
  event_type text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  resource_type text not null,
  resource_id text,
  outcome text not null,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz not null
);

create index recursive_earth_sync_events_occurred_idx
  on public.recursive_earth_sync_events(occurred_at desc);

create index recursive_earth_sync_events_actor_idx
  on public.recursive_earth_sync_events(actor_identity_id, occurred_at desc);

alter table public.recursive_earth_sync_events enable row level security;

create policy "recursive earth owner reads sync events"
  on public.recursive_earth_sync_events
  for select to authenticated
  using (public.is_recursive_earth_owner());

create policy "recursive earth owner appends sync events"
  on public.recursive_earth_sync_events
  for insert to authenticated
  with check (public.is_recursive_earth_owner());

grant select, insert on public.recursive_earth_sync_events to authenticated;
grant select, insert on public.recursive_earth_sync_events to service_role;

-- Intentionally no UPDATE or DELETE grants/policies for audit events.
-- Intentionally no grants to anon.
-- The server adapter must resolve identity_id from verified Auth UUID via
-- identities.external_auth_id; never use auth.uid() as identities.id.
-- Descendant records are intentionally excluded from record_type.
