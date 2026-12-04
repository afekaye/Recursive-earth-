import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8');

const migration001 = read('001_recursive_earth_rls.sql');
const migration002 = read('002_recursive_earth_extensions.sql');
const migration003 = read('003_recursive_earth_ucre_recoin_atomic.sql');
const syncSource = read('server/supabaseSync.ts');
const serverSource = read('server.ts');
const supabaseChecks = read('src/lib/supabaseCheck.ts');

test('Supabase Owner helper pins search_path and uses verified Auth identity', () => {
  const start = migration001.indexOf('CREATE OR REPLACE FUNCTION public.re_is_owner()');
  const end = migration001.indexOf('-- Enable Row Level Security', start);
  assert.ok(start >= 0 && end > start, 'Owner helper definition must exist');
  const helper = migration001.slice(start, end);
  assert.match(helper, /SECURITY DEFINER/);
  assert.match(helper, /SET search_path = ''/);
  assert.match(helper, /profile\.auth_user_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(helper, /REVOKE ALL ON FUNCTION public\.re_is_owner\(\) FROM PUBLIC/);
  assert.match(helper, /GRANT EXECUTE ON FUNCTION public\.re_is_owner\(\) TO authenticated, service_role/);
});

test('all migration 001 Owner-helper policies are scoped to authenticated', () => {
  const policies = [...migration001.matchAll(/CREATE POLICY ([a-z_]+) ON public\.[a-z_]+[\s\S]*?;/g)];
  const ownerPolicies = policies.filter(([, block]) => block.includes('public.re_is_owner()'));
  assert.ok(ownerPolicies.length >= 8, 'Expected the eight Owner policies');
  for (const [, policy] of ownerPolicies) {
    assert.match(policy, /TO authenticated/, policy.slice(0, 120));
  }
});

test('extension policies use the unified Owner helper and mapped profile identities', () => {
  assert.doesNotMatch(migration002, /public\.is_recursive_earth_owner\(\)/);
  const policies = [...migration002.matchAll(/CREATE POLICY "[^"]+" ON public\.[a-z_]+[\s\S]*?;/g)];
  assert.equal(policies.length, 7);
  for (const [, policy] of policies) {
    assert.match(policy, /TO authenticated/);
  }
  assert.match(migration002, /profile\.auth_user_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(migration002, /profile\.id::text = re_will_sessions\.user_id/);
  assert.match(migration002, /profile\.id::text = re_recoin_ledger\.recipient_id/);
});

test('UCRE and RECOIN policies never compare the local profile UUID directly to auth.uid()', () => {
  assert.doesNotMatch(migration003, /profile\.id\s*=\s*\(?SELECT auth\.uid/);
  assert.doesNotMatch(migration003, /profile\.id\s*=\s*auth\.uid\(\)/);
  const policies = [...migration003.matchAll(/CREATE POLICY ([a-z_]+) ON public\.[a-z_]+[\s\S]*?;/g)];
  assert.equal(policies.length, 5);
  for (const [, policy] of policies) {
    assert.match(policy, /TO authenticated/);
    assert.match(policy, /profile\.auth_user_id = \(SELECT auth\.uid\(\)\)/);
  }
});

test('Supabase readiness reports verification errors separately from missing tables', () => {
  assert.match(syncSource, /verificationErrors: string\[\]/);
  assert.match(syncSource, /code === '42P01'/);
  assert.match(syncSource, /code === 'PGRST205'/);
  assert.match(syncSource, /tablesReady =\s*connected && missingTables\.length === 0 && verificationErrors\.length === 0/);
});

test('automatic server startup does not run mutating diagnostic probes', () => {
  const start = serverSource.indexOf('// Startup performs readiness inspection');
  const end = serverSource.indexOf('startServer()', start);
  assert.ok(start >= 0 && end > start, 'Startup diagnostics block must exist');
  const startup = serverSource.slice(start, end);
  assert.doesNotMatch(startup, /verifySupabaseReadWrite\(/);
  assert.doesNotMatch(startup, /verifySupabaseRlsProtection\(/);
});

test('anonymous RLS verification is read-only and explicitly marks writes untested', () => {
  const start = supabaseChecks.indexOf('export async function verifySupabaseRlsProtection()');
  assert.ok(start >= 0);
  const fn = supabaseChecks.slice(start);
  assert.doesNotMatch(fn, /\.insert\(/);
  assert.match(fn, /anonWritesTested: false/);
  assert.match(fn, /No write probe was attempted/);
});
