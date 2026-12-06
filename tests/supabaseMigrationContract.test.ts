import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const syncSource = read('server/supabaseSync.ts');
const bridgeSource = read('server/supabaseBridge.ts');
const identityResolverSource = read('server/supabaseIdentityResolver.ts');
const serverSource = read('server.ts');
const supabaseChecks = read('src/lib/supabaseCheck.ts');
const mappingDoc = read('docs/SUPABASE_LIVE_SCHEMA_MAPPING.md');
const proposedSql = read('docs/SUPABASE_COMPATIBILITY_BRIDGE.proposed.sql');
const authSessionSql = read('docs/IDENTITY_SESSION_PERSISTENCE.proposed.sql');
const authSessionRpcSql = read('docs/SUPABASE_IDENTITY_SESSION_RPC.proposed.sql');
const authLogoutSource = read('server/supabaseAuthLogout.ts');
const sessionPersistenceSource = read('server/sessionPersistence.ts');
const localSessionPersistenceSource = read('server/localSessionPersistence.ts');
const supabaseSessionRepositorySource = read('server/supabaseSessionRepository.ts');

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


test('readiness contract respects app_owners composite key and exact column shape', () => {
  const ownerContract = proposedSql.match(/\('app_owners', array\[([^\]]+)\]::text\[\]\)/);
  assert.ok(ownerContract);
  assert.deepEqual(
    [...ownerContract[1].matchAll(/'([^']+)'/g)].map((match) => match[1]),
    ['app_id', 'identity_id', 'ownership_level']
  );
  assert.doesNotMatch(ownerContract[1], /'id'/);
});

test('typed adapter resolves Auth UUID to active internal identity UUID', () => {
  assert.match(identityResolverSource, /re_recursive_earth_resolve_identity/);
  assert.match(authSessionRpcSql, /i\.external_auth_id = p_external_auth_user_id/);
  assert.match(proposedSql, /i\.status = 'active'/);
  assert.match(identityResolverSource, /resolveInternalIdentityId/);
  assert.match(identityResolverSource, /if \(!UUID_PATTERN\.test\(verifiedAuthUserId\)\) return null/);
  assert.match(serverSource, /from '\.\/server\/supabaseIdentityResolver\.ts'/);
  assert.doesNotMatch(serverSource, /from '\.\/server\/supabaseBridge\.ts'/);
  assert.match(syncSource, /from '\.\/supabaseIdentityResolver\.ts'/);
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

test('auth-session schema proposal is private and server-only', () => {
  assert.match(authSessionSql, /create schema if not exists private/i);
  assert.match(authSessionSql, /create table if not exists private\.recursive_earth_auth_sessions/i);
  assert.match(authSessionSql, /enable row level security/i);
  assert.match(authSessionSql, /revoke all on table private\.recursive_earth_auth_sessions\s+from public, anon, authenticated/i);
  assert.doesNotMatch(authSessionSql, /revoke all on schema private/i);
  assert.match(authSessionSql, /grant select, insert, update on table private\.recursive_earth_auth_sessions\s+to service_role/i);
  assert.match(authSessionSql, /external_auth_session_id uuid/i);
  assert.doesNotMatch(authSessionSql, /(?:access_token|refresh_token|raw_token)\s+text/i);
});


test('Express uses the shared async session boundary without activating cloud persistence', () => {
  assert.match(sessionPersistenceSource, /export interface SessionPersistence/);
  assert.match(serverSource, /const sessionPersistence: SessionPersistence = new LocalSessionPersistence\(localSessionRepository\)/);
  assert.match(serverSource, /await sessionPersistence\.authorize\(/);
  assert.match(serverSource, /await sessionPersistence\.revoke\(/);
  assert.match(localSessionPersistenceSource, /this\.repository\.revokeExact\(input\)/);
  assert.match(supabaseSessionRepositorySource, /implements SessionPersistence/);
  assert.doesNotMatch(serverSource, /new SupabaseSessionRepository/);
});

test('Supabase Auth is revoked locally before an independent Recursive Earth session is issued', () => {
  const revokeAt = serverSource.indexOf('revokeTemporarySupabaseLoginSession(');
  const identityResolveAt = serverSource.indexOf('identityRepository.resolveVerifiedAuthIdentity(', revokeAt);
  const issueAt = serverSource.indexOf('issueApplicationSession(', identityResolveAt);
  assert.ok(revokeAt >= 0 && identityResolveAt > revokeAt && issueAt > identityResolveAt, 'upstream Auth revocation must precede identity mapping and app-session issuance');
  assert.match(authLogoutSource, /signOut\(verifiedAccessToken, 'local'\)/);
  assert.match(serverSource, /if \(!upstreamRevoked\)[\s\S]*?No Recursive Earth session was issued/);
  assert.match(authSessionSql, /auth_provider = 'supabase' and external_auth_user_id is not null/);
  assert.match(authSessionRpcSql, /p_auth_provider = 'supabase' and p_external_auth_user_id is null/);
  assert.match(authSessionRpcSql, /p_auth_provider = 'supabase' and p_external_auth_user_id is null/);
  assert.doesNotMatch(serverSource, /res\.json\(\{[^}]*refresh_token/);
});

test('identity/session RPC proposal is narrow, service-role gated, and token-minimal', () => {
  for (const fn of [
    're_recursive_earth_resolve_identity',
    're_recursive_earth_session_issue',
    're_recursive_earth_session_authorize',
    're_recursive_earth_session_revoke',
    're_recursive_earth_session_revoke_auth_session'
  ]) {
    assert.match(authSessionRpcSql, new RegExp('create or replace function public\\.' + fn));
    assert.match(authSessionRpcSql, new RegExp('revoke all on function public\\.' + fn));
    assert.match(authSessionRpcSql, new RegExp('grant execute on function public\\.' + fn + '[\\s\\S]*?to service_role', 'i'));
  }
  assert.equal((authSessionRpcSql.match(/coalesce\(auth\.jwt\(\) ->> 'role', ''\) <> 'service_role'/g) ?? []).length, 5);
  assert.match(authSessionRpcSql, /set search_path = ''/);
  assert.equal((authSessionRpcSql.match(/^\s*security invoker\s*$/gim) ?? []).length, 5);
  assert.doesNotMatch(authSessionRpcSql, /^\s*security definer\s*$/im);
  assert.match(authSessionRpcSql, /grant select \(id, external_auth_id, status\) on table public\.identities to service_role/i);
  assert.match(authSessionRpcSql, /s\.token_sha256 = p_token_sha256/);
  assert.match(authSessionRpcSql, /s\.expires_at > pg_catalog\.clock_timestamp\(\)/);
  assert.match(authSessionRpcSql, /p_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(authSessionRpcSql, /s\.revoked_at is null/);
  assert.match(authSessionRpcSql, /i\.status = 'active'/);
  assert.match(authSessionRpcSql, /revoke_auth_session/);
  assert.doesNotMatch(authSessionRpcSql, /(?:access_token|refresh_token|raw_token|password|cookie)\s+text/i);
  assert.doesNotMatch(authSessionRpcSql, /grant execute on function[\s\S]*?to (?:public|anon|authenticated)/i);
  assert.doesNotMatch(authSessionRpcSql, /\b(?:insert|update|delete)\s+(?:into )?public\.(?:identities|app_instances|generation_lineage|recursive_earth_root_registry)/i);
});
