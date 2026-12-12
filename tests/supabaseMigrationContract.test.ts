import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appendSyncEvent, writeSyncRecord } from '../server/supabaseBridge.ts';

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


test('bridge writes validate runtime payloads and schema version before duplicate success', () => {
  const start = bridgeSource.indexOf('export async function writeSyncRecord(');
  const end = bridgeSource.indexOf('export async function appendSyncEvent(', start);
  const writeFn = bridgeSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(writeFn, /allowedRecordTypes\.includes\(input\.recordType\)/);
  assert.match(writeFn, /Array\.isArray\(input\.payload\)/);
  assert.match(writeFn, /Object\.getPrototypeOf\(input\.payload\)/);
  assert.match(writeFn, /JSON\.stringify\(input\.payload\)/);
  const schemaCheck = writeFn.indexOf('if (Number(existing.schema_version) !== 1) return false;');
  const duplicateCheck = writeFn.indexOf('if (input.ignoreDuplicates) {');
  assert.ok(schemaCheck >= 0 && duplicateCheck > schemaCheck, 'unknown schema versions must fail before duplicate compatibility checks');
});

test('append-only audit writes validate event fields and JSON details at runtime', () => {
  const start = bridgeSource.indexOf('export async function appendSyncEvent(');
  const end = bridgeSource.indexOf('export async function readSyncRecords(', start);
  const appendFn = bridgeSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(appendFn, /allowedSeverities/);
  assert.match(appendFn, /allowedOutcomes/);
  assert.match(appendFn, /Number\.isFinite\(Date\.parse\(input\.occurredAt\)\)/);
  assert.match(appendFn, /Object\.getPrototypeOf\(input\.details\)/);
  assert.match(appendFn, /JSON\.stringify\(input\.details\)/);
  assert.match(appendFn, /\.insert\(/);
  assert.doesNotMatch(appendFn, /\.upsert\(|\.update\(|\.delete\(/);
});


test('writeSyncRecord rejects unsupported stored schema even when ignoreDuplicates is true', async () => {
  const makeClient = (schemaVersion: number) => ({
    from: () => ({
      select: () => ({
        match: () => ({
          maybeSingle: async () => ({
            data: {
              schema_version: schemaVersion,
              record_version: 1,
              identity_id: null,
              payload: { name: 'Example' },
              source_updated_at: '2026-12-10T10:00:00.000Z',
            },
            error: null,
          }),
        }),
      }),
    }),
  });
  const baseInput = {
    recordType: 'sector' as const,
    recordId: 'sector-1',
    payload: { name: 'Example' },
    ignoreDuplicates: true,
  };
  assert.equal(await writeSyncRecord(makeClient(2) as never, baseInput), false);
  assert.equal(await writeSyncRecord(makeClient(1) as never, baseInput), true);
});

test('writeSyncRecord rejects malformed runtime payloads before database access', async () => {
  let databaseAccessed = false;
  const client = {
    from: () => {
      databaseAccessed = true;
      throw new Error('database should not be accessed for malformed payload');
    },
  };
  const result = await writeSyncRecord(client as never, {
    recordType: 'sector',
    recordId: 'sector-1',
    payload: [] as never,
  });
  assert.equal(result, false);
  assert.equal(databaseAccessed, false);
});

test('appendSyncEvent rejects unsupported outcome before database access', async () => {
  let databaseAccessed = false;
  const client = {
    from: () => {
      databaseAccessed = true;
      throw new Error('database should not be accessed for invalid event');
    },
  };
  const result = await appendSyncEvent(client as never, {
    id: 'a2f0e3a1-24b2-4a71-8d88-43f0a7d1c0c2',
    actorEmail: 'owner@example.invalid',
    eventType: 'SYNC_TEST',
    severity: 'info',
    resourceType: 'sync',
    resourceId: null,
    outcome: 'unknown' as never,
    details: {},
    occurredAt: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(result, false);
  assert.equal(databaseAccessed, false);
});


function recordReadClient(existing: Record<string, unknown>) {
  return {
    from: () => ({
      select: () => ({
        match: () => ({
          maybeSingle: async () => ({ data: existing, error: null }),
        }),
      }),
      update: () => {
        throw new Error('update must not run for duplicate or stale-source checks');
      },
    }),
  };
}

test('record duplicate replay accepts identical content independent of object key order', async () => {
  const client = recordReadClient({
    schema_version: 1,
    record_version: 3,
    identity_id: null,
    payload: { nested: { b: 2, a: 1 }, name: 'Example' },
    source_updated_at: '2026-12-10T10:00:00.000Z',
  });
  assert.equal(await writeSyncRecord(client as never, {
    recordType: 'sector',
    recordId: 'sector-replay',
    payload: { name: 'Example', nested: { a: 1, b: 2 } },
    sourceUpdatedAt: '2026-12-10T11:00:00+01:00',
    ignoreDuplicates: true,
  }), true);
});

test('record duplicate replay rejects divergent payload or identity', async () => {
  const existing = {
    schema_version: 1,
    record_version: 2,
    identity_id: null,
    payload: { name: 'Original' },
    source_updated_at: '2026-12-10T10:00:00.000Z',
  };
  assert.equal(await writeSyncRecord(recordReadClient(existing) as never, {
    recordType: 'sector',
    recordId: 'sector-divergent',
    payload: { name: 'Changed' },
    ignoreDuplicates: true,
  }), false);
  assert.equal(await writeSyncRecord(recordReadClient(existing) as never, {
    recordType: 'sector',
    recordId: 'sector-divergent',
    payload: { name: 'Original' },
    identityId: 'a2f0e3a1-24b2-4a71-8d88-43f0a7d1c0c2',
    ignoreDuplicates: true,
  }), false);
});

test('older source revisions and equal-timestamp divergent content fail closed', async () => {
  const existing = {
    schema_version: 1,
    record_version: 5,
    identity_id: null,
    payload: { name: 'Newer' },
    source_updated_at: '2026-12-10T12:00:00.000Z',
  };
  assert.equal(await writeSyncRecord(recordReadClient(existing) as never, {
    recordType: 'sector',
    recordId: 'sector-order',
    payload: { name: 'Older' },
    sourceUpdatedAt: '2026-12-10T11:59:59.000Z',
  }), false);
  assert.equal(await writeSyncRecord(recordReadClient(existing) as never, {
    recordType: 'sector',
    recordId: 'sector-order',
    payload: { name: 'Different at same revision time' },
    sourceUpdatedAt: '2026-12-10T12:00:00.000Z',
  }), false);
});

test('audit duplicate replay compares canonical JSON and normalized timestamps', async () => {
  const existing = {
    actor_email: 'owner@example.invalid',
    event_type: 'SYNC_TEST',
    severity: 'info',
    resource_type: 'sync',
    resource_id: null,
    outcome: 'recorded',
    details: { nested: { b: 2, a: 1 }, action: 'saved' },
    occurred_at: '2026-12-10T10:00:00.000Z',
  };
  const client = {
    from: () => ({
      insert: async () => ({ error: { code: '23505' } }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: existing, error: null }),
        }),
      }),
    }),
  };
  assert.equal(await appendSyncEvent(client as never, {
    id: 'a2f0e3a1-24b2-4a71-8d88-43f0a7d1c0c2',
    actorEmail: 'owner@example.invalid',
    eventType: 'SYNC_TEST',
    severity: 'info',
    resourceType: 'sync',
    resourceId: null,
    outcome: 'recorded',
    details: { action: 'saved', nested: { a: 1, b: 2 } },
    occurredAt: '2026-12-10T11:00:00+01:00',
  }), true);
});


test('concurrent record insert accepts only a compatible unique-key winner', async () => {
  const winner = {
    schema_version: 1,
    record_version: 1,
    identity_id: null,
    payload: { name: 'Stable' },
    source_updated_at: '2026-12-10T10:00:00.000Z',
  };
  const makeRacingClient = (stored: Record<string, unknown>) => {
    let reads = 0;
    return {
      from: () => ({
        select: () => ({
          match: () => ({
            maybeSingle: async () => {
              reads += 1;
              return reads === 1
                ? { data: null, error: null }
                : { data: stored, error: null };
            },
          }),
        }),
        insert: async () => ({ error: { code: '23505' } }),
      }),
    };
  };
  const input = {
    recordType: 'sector' as const,
    recordId: 'sector-race',
    payload: { name: 'Stable' },
    sourceUpdatedAt: '2026-12-10T10:00:00.000Z',
  };
  assert.equal(await writeSyncRecord(makeRacingClient(winner) as never, input), true);
  assert.equal(await writeSyncRecord(makeRacingClient({
    ...winner,
    payload: { name: 'Conflicting winner' },
  }) as never, input), false);
});

test('record replay rejects a malformed stored source timestamp', async () => {
  assert.equal(await writeSyncRecord(recordReadClient({
    schema_version: 1,
    record_version: 1,
    identity_id: null,
    payload: { name: 'Stable' },
    source_updated_at: 'not-a-timestamp',
  }) as never, {
    recordType: 'sector',
    recordId: 'sector-corrupt-time',
    payload: { name: 'New attempt' },
    sourceUpdatedAt: '2026-12-10T11:00:00.000Z',
  }), false);
});
