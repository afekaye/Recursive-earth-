import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const sql = fs.readFileSync(
  'docs/architecture/drafts/recursive-earth-app-state-supabase-draft.sql',
  'utf8'
);
const executableSql = sql.replace(/^--.*$/gm, '');

test('application-state draft is additive and isolated in the private schema', () => {
  assert.ok(executableSql.includes('create table if not exists recursive_earth_private.app_state_snapshots'));
  assert.ok(executableSql.includes('create table if not exists recursive_earth_private.app_state_mutations'));
  assert.doesNotMatch(executableSql, /\b(?:drop|truncate)\s+(?:table|schema)\b/i);
  assert.doesNotMatch(executableSql, /\b(?:alter|update|delete)\s+(?:table\s+)?(?:public\.)?re_descendants\b/i);
  assert.ok(!executableSql.includes('recursive_earth_root_registry'));
  assert.ok(executableSql.includes('create or replace function public.read_recursive_earth_app_state_snapshot'));
  assert.ok(executableSql.includes('create or replace function public.commit_recursive_earth_app_state_snapshot'));
  assert.ok(executableSql.includes('from recursive_earth_private.app_state_snapshots'));
  assert.match(executableSql, /security invoker/i);
});

test('application-state tables and RPCs deny browser roles and grant service role only', () => {
  assert.match(executableSql, /alter table recursive_earth_private\.app_state_snapshots enable row level security/i);
  assert.match(executableSql, /alter table recursive_earth_private\.app_state_mutations enable row level security/i);
  assert.match(executableSql, /revoke all .* from public, anon, authenticated/is);
  assert.match(executableSql, /grant execute .* to service_role/is);
  assert.doesNotMatch(executableSql, /grant .* to (?:anon|authenticated)\b/i);
  assert.doesNotMatch(executableSql, /security\s+definer/i);
});

test('snapshot writes use optimistic revision and mutation idempotency', () => {
  assert.match(executableSql, /for update/i);
  assert.match(executableSql, /v_row\.revision <> p_expected_revision/i);
  assert.ok(executableSql.includes('primary key (installation_id, mutation_id)'));
  assert.ok(executableSql.includes('mutation_id_reused_with_different_payload'));
  assert.ok(executableSql.includes('revision_conflict'));
});

test('stored payload is an encrypted envelope with bounded size and integrity metadata', () => {
  assert.match(executableSql, /encrypted_envelope jsonb/i);
  assert.match(executableSql, /envelope_sha256 text/i);
  assert.match(executableSql, /revision > 0 and encrypted_envelope is not null/i);
  assert.match(executableSql, /envelope_sha256\s+is\s+not\s+null/i);
  assert.match(executableSql, /envelope_sha256\s+~/i);
  assert.match(executableSql, /p_envelope_sha256\s*!~/i);
  assert.match(executableSql, /pg_column_size\(encrypted_envelope\) <= 8388608/i);
  assert.equal((executableSql.match(/create table if not exists recursive_earth_private\.app_state_snapshots/gi) ?? []).length, 1);
  assert.equal((executableSql.match(/create or replace function public\.commit_recursive_earth_app_state_snapshot/gi) ?? []).length, 1);
});


test('general application-state journal does not store direct identity attributes', () => {
  assert.doesNotMatch(executableSql, /actor_email|actor_local_id|p_actor_email|p_actor_local_id/i);
  assert.match(executableSql, /mutation_id uuid not null/i);
  assert.match(executableSql, /action text not null/i);
});


test('app-state RPC privilege signatures match the identity-separated function contract', () => {
  const signature = /uuid, bigint, uuid, jsonb, text, text/g;
  assert.equal((executableSql.match(signature) ?? []).length, 2);
  assert.doesNotMatch(executableSql, /uuid, bigint, uuid, jsonb, text, text, text, text/i);
});
