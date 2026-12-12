import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const syncSource = read('server/supabaseSync.ts');
const bridgeSource = read('server/supabaseBridge.ts');
const serverSource = read('server.ts');
const supabaseChecks = read('src/lib/supabaseCheck.ts');
const mappingDoc = read('docs/SUPABASE_LIVE_SCHEMA_MAPPING.md');
const proposedSql = read('docs/SUPABASE_COMPATIBILITY_BRIDGE.proposed.sql');

test('readiness uses the restricted schema-status RPC rather than direct core-table grants', () => {
  assert.match(syncSource, /rpc\('recursive_earth_sync_schema_status'/);
  assert.doesNotMatch(syncSource, /\.from\(['"](?:identities|app_owners|app_access|app_instances|app_versions|generation_lineage|recursive_earth_root_registry)['"]\)/);
  for (const table of ['identities','app_owners','app_access','app_instances','app_versions','generation_lineage','recursive_earth_root_registry','experiments','reverse_engineering_operations','intelligence_sessions','recursive_earth_sync_records','recursive_earth_sync_events']) {
    assert.ok(proposedSql.includes("('" + table + "'") || proposedSql.includes("public." + table), table);
  }
  assert.match(proposedSql, /recursive_earth_sync_schema_status/);
  assert.match(proposedSql, /resolve_recursive_earth_sync_identity/);
  assert.match(syncSource, /CLOUD_SYNC_ENABLED = false/);
});

test('typed adapter resolves Auth UUID to active internal identity UUID', () => {
  assert.match(bridgeSource, /resolve_recursive_earth_sync_identity/);
  assert.match(proposedSql, /i\.external_auth_id = p_external_auth_id/);
  assert.match(proposedSql, /i\.status = 'active'/);
  assert.match(bridgeSource, /resolveInternalIdentityId/);
  assert.match(bridgeSource, /if \(!isUuid\(verifiedAuthUserId\)\) return null/);
});

test('bridge records use schema versions and optimistic revision checks', () => {
  assert.match(bridgeSource, /schema_version: 1/);
  assert.match(bridgeSource, /record_version: 1/);
  assert.match(bridgeSource, /\.eq\('record_version', expectedVersion\)/);
  assert.match(bridgeSource, /return !updateError && Boolean\(updated\)/);
  assert.match(bridgeSource, /Unknown schema versions and malformed payloads fail closed/);
});

test('audit event persistence is append-only and never upserts', () => {
  const start = bridgeSource.indexOf('export async function appendSyncEvent(');
  const end = bridgeSource.indexOf('export async function readSyncRecords(', start);
  const fn = bridgeSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /\.insert\(/);
  assert.doesNotMatch(fn, /\.upsert\(|\.update\(|\.delete\(/);
});

test('domain sync uses bridge records and does not target legacy re_* tables', () => {
  for (const type of ['profile_projection','platform_policy_projection','sector','reverse_engineering_case','quantum_experiment_projection','afekaye_session_projection']) {
    assert.ok(syncSource.includes("recordType: '" + type + "'"), type);
  }
  assert.match(syncSource, /appendSyncEvent\(sb/);
  assert.doesNotMatch(syncSource, /\.from\(['"]re_[a-z_]+['"]\)/);
  assert.doesNotMatch(syncSource, /\.from\(['"]app_instances['"]\)\.(?:insert|upsert|update|delete)/);
  assert.doesNotMatch(syncSource, /\.from\(['"]generation_lineage['"]\)\.(?:insert|upsert|update|delete)/);
});

test('canonical descendants are excluded from bridge writes and hydration', () => {
  const start = syncSource.indexOf('export async function syncDescendantToSupabase(');
  const end = syncSource.indexOf('export async function syncReCaseToSupabase(', start);
  const fn = syncSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(fn, /getSupabaseAdmin|writeSyncRecord|\.insert\(|\.upsert\(|\.update\(|\.delete\(/);
  assert.match(fn, /return false/);
  assert.match(syncSource, /descendants: \[\]/);
  assert.doesNotMatch(syncSource, /\.from\(['"]recursive_earth_root_registry['"]\)\.(?:insert|upsert|update|delete)/);
});

test('all cloud writes and hydration remain fail-closed until explicit go-live', () => {
  assert.match(syncSource, /let schemaReady = false/);
  assert.match(syncSource, /CLOUD_SYNC_ENABLED = false/);
  assert.match(syncSource, /schemaReady = tablesReady && CLOUD_SYNC_ENABLED/);
  assert.match(syncSource, /if \(!sb \|\| !schemaReady\) return false/);
  assert.match(syncSource, /if \(!sb \|\| !schemaReady \|\| !CLOUD_SYNC_ENABLED\) return null/);
});

test('adapter does not create or alter database schema at runtime', () => {
  const ddl = /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|POLICY|INDEX|FUNCTION|TRIGGER|SCHEMA)\b/i;
  assert.doesNotMatch(syncSource, ddl);
  assert.doesNotMatch(bridgeSource, ddl);
  assert.doesNotMatch(serverSource, ddl);
});

test('Owner diagnostic uses read-only canonical live tables', () => {
  const start = supabaseChecks.indexOf('export async function verifySupabaseReadWrite(');
  const end = supabaseChecks.indexOf('export interface SupabaseUrlShape', start);
  const fn = supabaseChecks.slice(start, end);
  assert.ok(start >= 0 && end > start);
  for (const table of ['identities','app_instances','app_owners','app_access','recursive_earth_root_registry']) {
    assert.ok(fn.includes("table: '" + table + "'") || fn.includes("from('" + table + "')"), table);
  }
  assert.doesNotMatch(fn, /\.insert\(|\.upsert\(|\.delete\(/);
  assert.match(fn, /Write\/read-back\/cleanup were not attempted/);
});

test('anonymous RLS verifier is read-only and states that writes are untested', () => {
  const start = supabaseChecks.indexOf('export async function verifySupabaseRlsProtection()');
  const fn = supabaseChecks.slice(start);
  assert.ok(start >= 0);
  assert.doesNotMatch(fn, /\.insert\(|\.upsert\(/);
  assert.match(fn, /anonWritesTested: false/);
  assert.match(fn, /No write probe was attempted/);
});

test('mapping document distinguishes the original 39-table dump from live 40-table schema', () => {
  assert.match(mappingDoc, /39 `public` application tables/);
  assert.match(mappingDoc, /does \*\*not\*\* contain `recursive_earth_root_registry`/);
  assert.match(mappingDoc, /40 public tables/);
  assert.match(mappingDoc, /3560a25703a04729f200d65d04a4554b9c08ee8e96171cb313e3ee6473b31cfe/);
});

test('bridge migration proposal excludes descendants and has append-only audit grants', () => {
  assert.match(proposedSql, /recursive_earth_sync_records/);
  assert.match(proposedSql, /recursive_earth_sync_events/);
  assert.doesNotMatch(proposedSql, /re_descendants/);
  assert.match(proposedSql, /Intentionally no UPDATE or DELETE grants\/policies for audit events/);
  assert.match(proposedSql, /Intentionally no grants to anon/);
});

test('startup performs readiness inspection only and no diagnostic writes', () => {
  const start = serverSource.indexOf('// Startup performs readiness inspection');
  const end = serverSource.indexOf('startServer()', start);
  const startup = serverSource.slice(start, end);
  assert.ok(start >= 0 && end > start, 'Startup diagnostics block must exist');
  assert.doesNotMatch(startup, /verifySupabaseReadWrite\(|verifySupabaseRlsProtection\(|\.insert\(|\.upsert\(/);
});


test('Supabase readiness is distinct from cloud-sync enablement', () => {
  assert.match(syncSource, /schemaReady: boolean/);
  assert.match(syncSource, /cloudSyncEnabled: boolean/);
  assert.match(syncSource, /schemaReady: physicalContractReady/);
  assert.match(syncSource, /cloudSyncEnabled: CLOUD_SYNC_ENABLED/);
});

test('sync request cannot hydrate while cloud sync is disabled or claim completion', () => {
  assert.match(read('server/store.ts'), /!status\.cloudSyncEnabled/);
  const start = serverSource.indexOf("app.post('/api/owner/supabase-sync'");
  const end = serverSource.indexOf("app.post('/api/owner/supabase-verify'", start);
  const route = serverSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(route, /outcome: allWritesSucceeded \? 'allowed' : 'recorded'/);
  assert.match(route, /No synchronization operation was attempted/);
  assert.doesNotMatch(route, /Completed non-destructive bi-directional Supabase synchronization/);
});


test('Supabase sync reports every attempted operation and does not ignore false results', () => {
  const storeSource = read('server/store.ts');
  const start = storeSource.indexOf('// 2. Non-destructively ensure local records not yet in Supabase exist remotely.');
  const end = storeSource.indexOf('const updatedStatus = await probeSupabaseStatus();', start);
  const syncLoop = storeSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(storeSource, /syncResults: \{ attempted: number; succeeded: number; skippedOrFailed: number \}/);
  assert.match(syncLoop, /recordSyncResult\(await syncProfileToSupabase/);
  assert.match(syncLoop, /recordSyncResult\(await syncPoliciesToSupabase/);
  assert.match(syncLoop, /recordSyncResult\(await syncAuditLogToSupabase/);
  assert.match(syncLoop, /else syncResults\.skippedOrFailed\+\+/);
});

test('Owner sync audit only describes completion when all attempted operations succeeded', () => {
  const start = serverSource.indexOf("app.post('/api/owner/supabase-sync'");
  const end = serverSource.indexOf("app.post('/api/owner/supabase-verify'", start);
  const route = serverSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(route, /out\.syncResults\.attempted > 0 && out\.syncResults\.skippedOrFailed === 0/);
  assert.match(route, /No synchronization operation was attempted/);
  assert.match(route, /skippedOrFailed=/);
});


test('profile sync reports missing verified Auth identity instead of silently skipping', () => {
  const start = syncSource.indexOf('export async function syncProfileToSupabase(');
  const end = syncSource.indexOf('export async function syncPolicy', start);
  const profileSync = syncSource.slice(start, end);
  assert.match(profileSync, /if \(!verifiedAuthUserId\)/);
  assert.match(profileSync, /no server-verified Supabase Auth UUID was supplied/);
  assert.match(profileSync, /email inference and client-supplied identity IDs are not accepted/);
  assert.match(profileSync, /resolveInternalIdentityId\(sb, verifiedAuthUserId\)/);
});
