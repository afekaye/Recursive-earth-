import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOfflineOutboxSnapshot,
  quarantineLegacyOfflineEntries,
} from '../server/offlineOutboxIsolation.poc';

test('quarantine preserves legacy rows without granting an account', () => {
  const rows = [
    { id: 'legacy-A', payload: { value: 1 } },
    { id: 'legacy-B', payload: { value: 2 } },
  ];
  const next = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows);
  assert.equal(next.entries.length, 0);
  assert.equal(next.quarantinedLegacy.length, 2);
  assert.deepEqual(next.quarantinedLegacy.map(row => row.raw), rows);
  assert.ok(next.quarantinedLegacy.every(row => row.reason === 'legacy_origin_unverifiable'));
});

test('stable source-row identity survives reordered, chunked, and replayed batches', () => {
  const rows = [
    { id: 'duplicate-source-id', payload: { value: 'A' } },
    { id: 'duplicate-source-id', payload: { value: 'B' } },
    { id: 'duplicate-source-id', payload: { value: 'C' } },
  ];
  const ids = ['source-A', 'source-B', 'source-C'];
  const first = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows.slice(0, 2), '2026-12-17T00:00:00.000Z', ids.slice(0, 2));
  const resumed = JSON.parse(JSON.stringify(first));
  const complete = quarantineLegacyOfflineEntries(resumed, [rows[2]], '2026-12-17T00:00:00.000Z', [ids[2]]);
  const replay = quarantineLegacyOfflineEntries(complete, [rows[2], rows[0], rows[1]], '2026-12-18T00:00:00.000Z', [ids[2], ids[0], ids[1]]);
  assert.equal(replay.quarantinedLegacy.length, 3);
  assert.deepEqual(
    replay.quarantinedLegacy.map(row => row.id).sort(),
    complete.quarantinedLegacy.map(row => row.id).sort(),
  );
  assert.deepEqual(
    replay.quarantinedLegacy.map(row => row.sourceRowId).sort(),
    ids.slice().sort(),
  );
});

test('content-derived identities are independent of batch order', () => {
  const rows = [{ id: 'same', value: 'A' }, { id: 'same', value: 'B' }];
  const a = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows);
  const b = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [...rows].reverse());
  assert.deepEqual(a.quarantinedLegacy.map(row => row.id).sort(), b.quarantinedLegacy.map(row => row.id).sort());
});

test('ambiguous content-only duplicate rows fail closed', () => {
  const duplicate = [{ id: 'same', value: 1 }, { id: 'same', value: 1 }];
  assert.throws(
    () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), duplicate),
    /legacy_duplicate_identity_ambiguous/,
  );
});

test('legacy JSON canonicalization rejects Proxy, accessors, sparse arrays, symbols, cycles, and negative zero', () => {
  const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get: () => 'must not run' });
  const sparse = new Array(2);
  const symbol = { value: 1, [Symbol('hidden')]: 2 };
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const cases: unknown[] = [
    new Proxy({ id: 'proxy' }, {}),
    accessor,
    sparse,
    symbol,
    cyclic,
    { amount: -0 },
    new Date('2026-01-01T00:00:00.000Z'),
  ];
  for (const value of cases) {
    assert.throws(
      () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [value]),
      /legacy_raw_unsupported_at_index_0/,
    );
  }
});

test('stable identity arguments must be complete and unique', () => {
  const rows = [{ id: 'A' }, { id: 'B' }];
  assert.throws(
    () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows, undefined, ['only-one']),
    /legacy_row_identity_invalid/,
  );
  assert.throws(
    () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows, undefined, ['same', 'same']),
    /legacy_row_identity_invalid/,
  );
});
