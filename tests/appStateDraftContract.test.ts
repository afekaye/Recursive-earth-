import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const sql = fs.readFileSync(
  'docs/architecture/drafts/recursive-earth-app-state-supabase-draft.sql',
  'utf8'
);
const executableSql = sql.replace(/^--.*$/gm, '');

test('application-state draft is additive and isolated in the private schema', () => {
  assert.match(executableSql, /create table if not exists recursive_earth_private\.app_state_snapshots/i);
  assert.match(executableSql, /create table if not exists recursive_earth_private\.app_state_mutations/i);
  assert.doesNotMatch(executableSql, /\b(?:drop|truncate)\s+(?:table|schema)\b/i);
  assert.doesNotMatch(executableSql, /\b(?:alter|update|delete)\s+(?:table\s+)?(?:public\.)?re_descendants\b/i);
  assert.doesNotMatch(executableSql, /recursive_earth_root_registry/i);
  assert.match(executableSql, /create or replace function public\.read_recursive_earth_app_state_snapshot/i);
  assert.match(executableSql, /create or replace function public\.commit_recursive_earth_app_state_snapshot/i);
  assert.match(executableSql, /from recursive_earth_private\.app_state_snapshots/i);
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
  assert.match(executableSql, /primary key \(installation_id, mutation_id\)/i);
  assert.match(executableSql, /mutation_id_reused_with_different_payload/i);
  assert.match(executableSql, /revision_conflict/i);
});

test('stored payload is an encrypted envelope with bounded size and integrity metadata', () => {
  assert.match(executableSql, /encrypted_envelope jsonb/i);
  assert.match(executableSql, /envelope_sha256 text/i);
  assert.match(executableSql, /p_envelope_sha256 is null/i);
  assert.match(executableSql, /revision > 0 and encrypted_envelope is not null\s+and envelope_sha256 ~ '\^\[0-9a-f\]\{64\}\
  assert.match(executableSql, /pg_column_size\(encrypted_envelope\) <= 8388608/i);
  assert.match(executableSql, /p_envelope_sha256 !~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.match(executableSql, /envelope_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.equal((executableSql.match(/create table if not exists recursive_earth_private\.app_state_snapshots/gi) ?? []).length, 1);
  assert.equal((executableSql.match(/create or replace function public\.commit_recursive_earth_app_state_snapshot/gi) ?? []).length, 1);
});
/i);
  assert.match(executableSql, /pg_column_size\(encrypted_envelope\) <= 8388608/i);
  assert.match(executableSql, /p_envelope_sha256 !~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.match(executableSql, /envelope_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.equal((executableSql.match(/create table if not exists recursive_earth_private\.app_state_snapshots/gi) ?? []).length, 1);
  assert.equal((executableSql.match(/create or replace function public\.commit_recursive_earth_app_state_snapshot/gi) ?? []).length, 1);
});
