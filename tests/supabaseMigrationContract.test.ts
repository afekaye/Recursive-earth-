import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8');

const syncSource = read('server/supabaseSync.ts');
const serverSource = read('server.ts');
const supabaseChecks = read('src/lib/supabaseCheck.ts');
const mappingDoc = read('docs/SUPABASE_LIVE_SCHEMA_MAPPING.md');

test('Supabase readiness probes the canonical live schema, not absent legacy re_* tables', () => {
  assert.match(syncSource, /const REQUIRED_TABLES = \[/);
  for (const table of [
    'identities',
    'app_owners',
    'app_access',
    'app_instances',
    'app_versions',
    'generation_lineage',
    'recursive_earth_root_registry',
    'experiments',
    'reverse_engineering_operations',
    'intelligence_sessions',
  ]) assert.ok(syncSource.includes(`'${table}'`), table);
  assert.match(syncSource, /code === '42P01'/);
  assert.match(syncSource, /code === 'PGRST205'/);
  assert.match(syncSource, /verificationErrors: string\[\]/);
  assert.match(syncSource, /physicalContractReady =\s*connected && missingTables\.length === 0 && verificationErrors\.length === 0/);
  assert.match(syncSource, /const LIVE_SCHEMA_COMPATIBILITY_APPROVED = false/);
  assert.match(syncSource, /tablesReady = physicalContractReady && LIVE_SCHEMA_COMPATIBILITY_APPROVED/);
  assert.match(syncSource, /typed compatibility bridge is not installed/);
});

test('the application sync adapter never creates or alters database schema', () => {
  const ddl = /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|POLICY|INDEX|FUNCTION|TRIGGER|SCHEMA)\b/i;
  assert.doesNotMatch(syncSource, ddl);
  assert.doesNotMatch(serverSource, ddl);
});

test('all Supabase writes and snapshot hydration require a fully verified schema', () => {
  assert.match(syncSource, /let schemaReady = false/);
  assert.match(syncSource, /schemaReady = tablesReady/);
  assert.equal((syncSource.match(/if \(!sb \|\| !schemaReady\) return false;/g) || []).length, 7);
  assert.match(syncSource, /Descendant cloud synchronization is disabled by the Owner preservation boundary/);
  assert.match(syncSource, /if \(!sb \|\| !schemaReady \|\| !LIVE_SCHEMA_COMPATIBILITY_APPROVED\) return null/);
});

test('sync writes are limited to the declared application tables and never create tables', () => {
  const required = [
    're_profiles',
    're_sectors',
    're_reverse_engineering_cases',
    're_quantum_experiments',
    're_afekaye_sessions',
    're_platform_policies',
    're_audit_logs',
  ];
  for (const table of required) assert.ok(syncSource.includes(`'${table}'`), table);
  assert.doesNotMatch(syncSource, /CREATE\s+TABLE/i);
  assert.doesNotMatch(syncSource, /\.from\(['\"]re_descendants['\"]\)/);
});

test('automatic server startup performs readiness inspection only', () => {
  const start = serverSource.indexOf('// Startup performs readiness inspection');
  const end = serverSource.indexOf('startServer()', start);
  assert.ok(start >= 0 && end > start, 'Startup diagnostics block must exist');
  const startup = serverSource.slice(start, end);
  assert.doesNotMatch(startup, /verifySupabaseReadWrite\(/);
  assert.doesNotMatch(startup, /verifySupabaseRlsProtection\(/);
});

test('the Owner Supabase diagnostic is read-only and probes canonical live tables', () => {
  const start = supabaseChecks.indexOf('export async function verifySupabaseReadWrite(');
  const end = supabaseChecks.indexOf('export interface SupabaseUrlShape', start);
  assert.ok(start >= 0 && end > start);
  const fn = supabaseChecks.slice(start, end);
  assert.match(fn, /'identities'/);
  assert.match(fn, /'app_instances'/);
  assert.match(fn, /'app_owners'/);
  assert.match(fn, /'app_access'/);
  assert.match(fn, /'recursive_earth_root_registry'/);
  assert.doesNotMatch(fn, /\.insert\(/);
  assert.doesNotMatch(fn, /\.upsert\(/);
  assert.doesNotMatch(fn, /\.delete\(/);
  assert.match(fn, /Write\/read-back\/cleanup were not attempted/);
});

test('the anonymous RLS verifier is read-only and states that writes are untested', () => {
  const start = supabaseChecks.indexOf('export async function verifySupabaseRlsProtection()');
  assert.ok(start >= 0);
  const fn = supabaseChecks.slice(start);
  assert.doesNotMatch(fn, /\.insert\(/);
  assert.doesNotMatch(fn, /\.upsert\(/);
  assert.match(fn, /anonWritesTested: false/);
  assert.match(fn, /No write probe was attempted/);
});

test('the live schema mapping explicitly rejects wholesale duplicate migrations', () => {
  assert.match(mappingDoc, /Do not apply the three `re_\*` migrations wholesale/);
  assert.match(mappingDoc, /no database changes/);
  assert.match(mappingDoc, /shared-core, additive-domain model/);
});

test('startup does not execute diagnostic write probes against the live project', () => {
  const start = serverSource.indexOf('// Startup performs readiness inspection');
  const end = serverSource.indexOf('startServer()', start);
  const startup = serverSource.slice(start, end);
  assert.doesNotMatch(startup, /verifySupabaseReadWrite/);
  assert.doesNotMatch(startup, /\.insert\(/);
  assert.doesNotMatch(startup, /\.upsert\(/);
});


test('canonical descendants are excluded from cloud writes and snapshot hydration', () => {
  assert.doesNotMatch(syncSource, /\.from\(['\"]re_descendants['\"]\)/);
  const start = syncSource.indexOf('export async function syncDescendantToSupabase(');
  const end = syncSource.indexOf('export async function syncReCaseToSupabase(', start);
  assert.ok(start >= 0 && end > start);
  const descendantSync = syncSource.slice(start, end);
  assert.doesNotMatch(descendantSync, /getSupabaseAdmin|\.insert\(|\.upsert\(|\.update\(|\.delete\(/);
  assert.match(descendantSync, /return false/);
});
