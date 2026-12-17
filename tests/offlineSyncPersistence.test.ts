import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listOfflineMutations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  partitionOfflineMutationsForActor,
  sortOfflineMutations,
  validateOfflineReconciliationResponse,
  validateCachedEcosystemSnapshot,
} from '../src/lib/offlineSync';
import type { OfflineMutation } from '../src/types/recursiveEarth';

test('offline snapshot persistence reports unavailable browser storage instead of claiming success', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: undefined,
  });

  try {
    const saved = await saveOfflineSnapshot('snapshot-storage-unavailable', { value: 'preserve' });
    assert.equal(saved, false, 'storage failure must be visible to the caller');

    const loaded = await loadOfflineSnapshot('snapshot-storage-unavailable');
    assert.equal(loaded.status, 'unavailable', 'unavailable storage must be distinguishable from a missing snapshot');

    const queued = await listOfflineMutations('offline-test-owner');
    assert.equal(queued, null, 'an unreadable queue must not be mistaken for a genuinely empty queue');
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  }
});

test('offline queue entries are replayed in creation order, not random IndexedDB key order', () => {
  const queued = [
    {
      id: 'later',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:02.000Z',
      label: 'later',
    },
    {
      id: 'earlier',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:01.000Z',
      label: 'earlier',
    },
  ] as OfflineMutation[];

  assert.deepEqual(sortOfflineMutations(queued).map((item) => item.id), ['earlier', 'later']);
});


function offlineMutationFixture(id: string, transaction_id = id): OfflineMutation {
  return {
    id,
    owner_user_id: 'offline-test-owner',
    transaction_id,
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: id },
    created_at: '2026-12-17T00:00:00.000Z',
    label: id,
  };
}

test('offline reconciliation accepts exactly one valid result for every submitted mutation', () => {
  const submitted = [
    offlineMutationFixture('queue-a', 'transaction-a'),
    offlineMutationFixture('queue-b', 'transaction-b'),
  ];
  const response = validateOfflineReconciliationResponse({
    current_revision: 12,
    results: [
      { id: 'queue-b', transaction_id: 'transaction-b', status: 'conflict_review', message: 'Review required.', current_revision: 12 },
      { id: 'queue-a', transaction_id: 'transaction-a', status: 'applied', message: 'Applied.', current_revision: 11 },
    ],
  }, submitted);

  assert.ok(response);
  assert.equal(response.results.length, 2);
  assert.equal(response.current_revision, 12);
});

test('offline reconciliation rejects incomplete, duplicate, unknown and malformed results before acknowledgement', () => {
  const submitted = [
    offlineMutationFixture('queue-a', 'transaction-a'),
    offlineMutationFixture('queue-b', 'transaction-b'),
  ];
  const validA = { id: 'queue-a', transaction_id: 'transaction-a', status: 'applied', message: 'Applied.', current_revision: 2 };
  const validB = { id: 'queue-b', transaction_id: 'transaction-b', status: 'error', message: 'Retry.', current_revision: 2 };

  assert.equal(validateOfflineReconciliationResponse({ current_revision: 2, results: [validA] }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({ current_revision: 2, results: [validA, validA] }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({
    current_revision: 2,
    results: [validA, { ...validB, id: 'not-submitted' }],
  }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({
    current_revision: 2,
    results: [validA, { ...validB, status: 'unknown_status' }],
  }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({
    current_revision: 2,
    results: [validA, { ...validB, transaction_id: 'wrong-transaction' }],
  }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({ current_revision: -1, results: [validA, validB] }, submitted), null);
  assert.equal(validateOfflineReconciliationResponse({ results: [validA, validB] }, submitted), null);
});

test('offline reconciliation validates empty batches and rejects duplicate submitted queue identities', () => {
  assert.deepEqual(
    validateOfflineReconciliationResponse({ current_revision: 0, results: [] }, []),
    { current_revision: 0, results: [] },
  );
  const duplicate = [offlineMutationFixture('same-id'), offlineMutationFixture('same-id')];
  assert.equal(
    validateOfflineReconciliationResponse({ current_revision: 1, results: [] }, duplicate),
    null,
  );
});


test('offline queue partition only returns mutations bound to the active account', () => {
  const actorA = offlineMutationFixture('actor-a-item', 'actor-a-transaction');
  const actorB = {
    ...offlineMutationFixture('actor-b-item', 'actor-b-transaction'),
    owner_user_id: 'actor-b',
  };
  const legacy = {
    id: 'legacy-unassigned-item',
    transaction_id: 'legacy-transaction',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'Legacy item' },
    created_at: '2026-12-17T00:00:00.000Z',
    label: 'Legacy item',
  };
  const persisted = [actorB, legacy, actorA];
  const partitioned = partitionOfflineMutationsForActor(persisted, 'offline-test-owner');

  assert.ok(partitioned);
  assert.deepEqual(partitioned.mutations.map((item) => item.id), ['actor-a-item']);
  assert.equal(partitioned.blockedLegacyCount, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy, 'owner_user_id'), false);
  assert.equal(persisted.length, 3, 'partitioning must preserve every persisted record');
});

test('offline queue partition fails closed for malformed records owned by the active account', () => {
  const malformed = {
    ...offlineMutationFixture('bad-actor-item'),
    endpoint: 'not-an-api-route',
  };
  assert.equal(
    partitionOfflineMutationsForActor([malformed], 'offline-test-owner'),
    null,
  );
  assert.equal(partitionOfflineMutationsForActor([], ''), null);
});

test('cached ecosystem snapshots require matching account identity and core collections', () => {
  const valid = {
    user: { id: 'owner-a' },
    policies: {},
    sectors: [],
    descendants: [],
    quantum_experiments: [],
    hardware_profiles: [],
    reverse_engineering_cases: [],
    audit_logs: [],
    desktop_preferences: {
      theme: 'sovereign-obsidian',
      pinned_app_ids: ['app:overview'],
      desktop_shortcut_ids: [],
      recent_app_ids: [],
      favorite_app_ids: [],
      compact_dock: false,
      show_desktop_clock_widget: true,
      updated_at: '2026-12-17T00:00:00.000Z',
    },
    ecosystem_checkpoints: [],
    sync_revision: 4,
  };
  assert.equal(validateCachedEcosystemSnapshot(valid, 'owner-a'), true);
  assert.equal(validateCachedEcosystemSnapshot(valid, 'owner-b'), false);
  assert.equal(validateCachedEcosystemSnapshot({ ...valid, sectors: null }, 'owner-a'), false);
  assert.equal(validateCachedEcosystemSnapshot({ ...valid, ecosystem_checkpoints: {} }, 'owner-a'), false);
  assert.equal(validateCachedEcosystemSnapshot({ ...valid, sync_revision: -1 }, 'owner-a'), false);
  assert.equal(validateCachedEcosystemSnapshot({ ...valid, economy_overview: { wallets: [] } }, 'owner-a'), false);
  assert.equal(validateCachedEcosystemSnapshot({
    ...valid,
    desktop_preferences: {
      theme: 'sovereign-obsidian',
      pinned_app_ids: ['app:overview'],
      desktop_shortcut_ids: [],
      recent_app_ids: [],
      favorite_app_ids: [],
      compact_dock: false,
      show_desktop_clock_widget: true,
      updated_at: '2026-12-17T00:00:00.000Z',
    },
  }, 'owner-a'), true);
  assert.equal(validateCachedEcosystemSnapshot({
    ...valid,
    desktop_preferences: { theme: 'sovereign-obsidian', pinned_app_ids: 'not-an-array' },
  }, 'owner-a'), false);
});

test('cached ecosystem snapshots reject malformed nested economy and atomic recovery groups', () => {
  const base = {
    user: { id: 'owner-a' },
    policies: {},
    sectors: [],
    descendants: [],
    quantum_experiments: [],
    hardware_profiles: [],
    reverse_engineering_cases: [],
    audit_logs: [],
  };
  assert.equal(validateCachedEcosystemSnapshot({
    ...base,
    economy_overview: {
      recoin_state: { policy: {}, ledger: [], balances: {} },
      wallets: [], love_contributions: [], value_registry: [], ulvees_exchanges: [],
      intelligence: {},
    },
  }, 'owner-a'), true);
  assert.equal(validateCachedEcosystemSnapshot({
    ...base,
    atomic_overview: { projects: [], digital_twins: [], reinvestments: [], capability_notice: 'ready' },
  }, 'owner-a'), true);
  assert.equal(validateCachedEcosystemSnapshot({
    ...base,
    atomic_overview: { projects: {}, digital_twins: [], reinvestments: [], capability_notice: 'ready' },
  }, 'owner-a'), false);
});
