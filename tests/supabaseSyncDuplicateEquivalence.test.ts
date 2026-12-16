import assert from 'node:assert/strict';
import test from 'node:test';
import { writeSyncRecord, type SyncRecordType } from '../server/supabaseBridge';

const RECORD_TYPE: SyncRecordType = 'sector';
const RECORD_ID = '20000000-0000-4000-8000-000000000001';
const IDENTITY_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_UPDATED_AT = '2026-12-10T10:00:00.000Z';

function mockExistingRecord(existing: Record<string, unknown>) {
  let selectedColumns = '';
  let updateCalled = false;
  const query = {
    select(columns: string) {
      selectedColumns = columns;
      return this;
    },
    match() {
      return this;
    },
    maybeSingle: async () => ({ data: existing, error: null }),
    update() {
      updateCalled = true;
      return this;
    },
    eq() {
      return this;
    },
  };
  const client = {
    from: (table: string) => {
      assert.equal(table, 'recursive_earth_sync_records');
      return query;
    },
  };
  return {
    client: client as never,
    get selectedColumns() { return selectedColumns; },
    get updateCalled() { return updateCalled; },
  };
}

const basePayload = {
  code: 'CORE',
  metadata: { version: 2, labels: ['owner', 'local'] },
};

function existingRecord(overrides: Record<string, unknown> = {}) {
  return {
    record_version: 4,
    schema_version: 1,
    payload: basePayload,
    identity_id: IDENTITY_ID,
    source_updated_at: SOURCE_UPDATED_AT,
    ...overrides,
  };
}

test('ignoreDuplicates accepts an existing record only when payload and identity are equivalent', async () => {
  const mock = mockExistingRecord(existingRecord({
    // Key ordering differs, but canonical JSON content is equivalent.
    payload: { metadata: { labels: ['owner', 'local'], version: 2 }, code: 'CORE' },
  }));
  const result = await writeSyncRecord(mock.client, {
    recordType: RECORD_TYPE,
    recordId: RECORD_ID,
    payload: basePayload,
    identityId: IDENTITY_ID,
    sourceUpdatedAt: SOURCE_UPDATED_AT,
    ignoreDuplicates: true,
  });

  assert.equal(result, true);
  assert.match(mock.selectedColumns, /payload/);
  assert.match(mock.selectedColumns, /identity_id/);
  assert.match(mock.selectedColumns, /source_updated_at/);
  assert.equal(mock.updateCalled, false);
});

test('ignoreDuplicates rejects top-level and nested __proto__ payload differences', async () => {
  const existingTopLevel = JSON.parse(
    '{"__proto__":{"unexpected":"value"},"record":"same"}'
  ) as Record<string, unknown>;
  const attemptedTopLevel = JSON.parse(
    '{"record":"same"}'
  ) as Record<string, unknown>;
  const topLevel = mockExistingRecord(existingRecord({ payload: existingTopLevel }));
  assert.equal(await writeSyncRecord(topLevel.client, {
    recordType: RECORD_TYPE,
    recordId: RECORD_ID,
    payload: attemptedTopLevel,
    identityId: IDENTITY_ID,
    sourceUpdatedAt: SOURCE_UPDATED_AT,
    ignoreDuplicates: true,
  }), false, 'a top-level __proto__ key must remain part of payload equivalence');

  const existingNested = JSON.parse(
    '{"metadata":{"__proto__":{"nested":"value"},"flag":true}}'
  ) as Record<string, unknown>;
  const attemptedNested = JSON.parse(
    '{"metadata":{"flag":true}}'
  ) as Record<string, unknown>;
  const nested = mockExistingRecord(existingRecord({ payload: existingNested }));
  assert.equal(await writeSyncRecord(nested.client, {
    recordType: RECORD_TYPE,
    recordId: RECORD_ID,
    payload: attemptedNested,
    identityId: IDENTITY_ID,
    sourceUpdatedAt: SOURCE_UPDATED_AT,
    ignoreDuplicates: true,
  }), false, 'a nested __proto__ key must remain part of payload equivalence');
});

test('ignoreDuplicates rejects payload, identity, and explicit source timestamp mismatches', async () => {
  const payloadMismatch = mockExistingRecord(existingRecord({
    payload: { ...basePayload, code: 'DIFFERENT' },
  }));
  assert.equal(await writeSyncRecord(payloadMismatch.client, {
    recordType: RECORD_TYPE, recordId: RECORD_ID,
    payload: basePayload, identityId: IDENTITY_ID, ignoreDuplicates: true,
  }), false);

  const identityMismatch = mockExistingRecord(existingRecord({ identity_id: null }));
  assert.equal(await writeSyncRecord(identityMismatch.client, {
    recordType: RECORD_TYPE, recordId: RECORD_ID,
    payload: basePayload, identityId: IDENTITY_ID, ignoreDuplicates: true,
  }), false);

  const timestampMismatch = mockExistingRecord(existingRecord({ source_updated_at: '2026-12-09T00:00:00.000Z' }));
  assert.equal(await writeSyncRecord(timestampMismatch.client, {
    recordType: RECORD_TYPE, recordId: RECORD_ID,
    payload: basePayload, identityId: IDENTITY_ID,
    sourceUpdatedAt: SOURCE_UPDATED_AT, ignoreDuplicates: true,
  }), false);
});

test('ignoreDuplicates fails closed for unknown schema or invalid revision', async () => {
  const unknownSchema = mockExistingRecord(existingRecord({ schema_version: 2 }));
  assert.equal(await writeSyncRecord(unknownSchema.client, {
    recordType: RECORD_TYPE, recordId: RECORD_ID,
    payload: basePayload, identityId: IDENTITY_ID, ignoreDuplicates: true,
  }), false);

  const invalidRevision = mockExistingRecord(existingRecord({ record_version: 0 }));
  assert.equal(await writeSyncRecord(invalidRevision.client, {
    recordType: RECORD_TYPE, recordId: RECORD_ID,
    payload: basePayload, identityId: IDENTITY_ID, ignoreDuplicates: true,
  }), false);
});
