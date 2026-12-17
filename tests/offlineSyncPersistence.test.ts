import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign as signReceipt } from 'node:crypto';
import { serializeOfflineReceiptForSignature, verifyTrustedOfflineReceipt } from '../server/offlineReceiptAuth';
import {
  listOfflineMutations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  partitionOfflineMutationsForActor,
  sortOfflineMutations,
  validateOfflineReconciliationResponse,
  partitionOfflineMutationsForReplay,
  getOfflineReconciliationDisposition,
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

test('offline conflict-review entries remain local and are excluded from automatic replay', () => {
  const pending = offlineMutationFixture('pending-entry');
  const retry = { ...offlineMutationFixture('retry-entry'), status: 'retry_required' as const };
  const conflict = { ...offlineMutationFixture('conflict-entry'), status: 'conflict_review' as const };
  const partition = partitionOfflineMutationsForReplay([conflict, retry, pending]);

  assert.deepEqual(partition.replayable.map((item) => item.id), ['pending-entry', 'retry-entry']);
  assert.deepEqual(partition.reviewRequired.map((item) => item.id), ['conflict-entry']);
  assert.equal(conflict.status, 'conflict_review', 'review state must not be mutated by partitioning');
});

test('unauthorized reconciliation outcomes are review holds, not transient retries', () => {
  assert.equal(getOfflineReconciliationDisposition('rejected_unauthorized'), 'review');
  assert.equal(getOfflineReconciliationDisposition('conflict_review'), 'review');
  assert.equal(getOfflineReconciliationDisposition('error'), 'retry');
  assert.equal(getOfflineReconciliationDisposition('applied'), 'acknowledge');
  assert.equal(getOfflineReconciliationDisposition('already_applied_idempotent'), 'acknowledge');
});


interface FakeOfflineDatabaseState {
  stores: Map<string, Map<string, unknown>>;
}

function createFakeIndexedDb(
  databases: Map<string, FakeOfflineDatabaseState>,
  fault?: { failNextWrite: boolean },
): IDBFactory {
  const factory = {
    open(name: string) {
      const request: Record<string, any> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        let state = databases.get(name);
        const isNew = !state;
        if (!state) {
          state = { stores: new Map() };
          databases.set(name, state);
        }
        const databaseState = state;
        const database: Record<string, any> = {
          objectStoreNames: {
            contains: (storeName: string) => databaseState.stores.has(storeName),
          },
          createObjectStore: (storeName: string) => {
            databaseState.stores.set(storeName, new Map());
            return {};
          },
          close: () => undefined,
          transaction: (_storeName: string) => {
            const staged: Array<() => void> = [];
            const transaction: Record<string, any> = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              aborted: false,
              completed: false,
              abort() {
                if (transaction.completed) return;
                transaction.aborted = true;
                queueMicrotask(() => {
                  if (transaction.completed) return;
                  transaction.completed = true;
                  transaction.onabort?.({ target: transaction });
                });
              },
              objectStore: (requestedStoreName: string) => {
                const store = databaseState.stores.get(requestedStoreName);
                if (!store) throw new Error('Unknown fake IndexedDB store: ' + requestedStoreName);
                const makeRequest = (run: () => unknown) => {
                  const result: Record<string, any> = {
                    result: undefined,
                    error: null,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    if (transaction.aborted) return;
                    try {
                      result.result = run();
                      result.onsuccess?.({ target: result });
                    } catch (error) {
                      result.error = error;
                      result.onerror?.({ target: result });
                    }
                  });
                  return result;
                };
                const finish = () => queueMicrotask(() => {
                  if (transaction.completed) return;
                  transaction.completed = true;
                  if (transaction.aborted) {
                    transaction.onabort?.({ target: transaction });
                    return;
                  }
                  for (const commit of staged) commit();
                  transaction.oncomplete?.({ target: transaction });
                });
                return {
                  get: (key: string) => {
                    const req = makeRequest(() => store.get(key));
                    finish();
                    return req;
                  },
                  getAll: () => {
                    const req = makeRequest(() => [...store.values()]);
                    finish();
                    return req;
                  },
                  put: (value: Record<string, unknown>) => {
                    if (fault?.failNextWrite) {
                      fault.failNextWrite = false;
                      transaction.abort();
                      return {};
                    }
                    staged.push(() => store.set(String(value.id ?? value.key), structuredClone(value)));
                    finish();
                    return {};
                  },
                  delete: (key: string) => {
                    staged.push(() => store.delete(key));
                    finish();
                    return {};
                  },
                };
              },
            };
            return transaction;
          },
        };
        request.result = database;
        if (isNew) request.onupgradeneeded?.({ target: request });
        request.onsuccess?.({ target: request });
      });
      return request;
    },
  };
  return factory as unknown as IDBFactory;
}

test('offline queue and snapshot survive a fresh IndexedDB adapter after an interrupted acknowledgement', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const databases = new Map<string, FakeOfflineDatabaseState>();
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: createFakeIndexedDb(databases),
  });

  try {
    const mutation = offlineMutationFixture('restart-entry', 'restart-transaction');
    const { enqueueOfflineMutation, clearOfflineMutation } = await import('../src/lib/offlineSync');
    await enqueueOfflineMutation(mutation);
    assert.equal(await saveOfflineSnapshot('restart-snapshot', { revision: 9 }), true);

    // Simulate a new page/process: discard the adapter instance but retain durable DB state.
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: createFakeIndexedDb(databases),
    });

    const recovered = await listOfflineMutations('offline-test-owner');
    assert.ok(recovered);
    assert.deepEqual(recovered.mutations.map((item) => item.id), ['restart-entry']);
    assert.equal(recovered.mutations[0].transaction_id, 'restart-transaction');

    const snapshot = await loadOfflineSnapshot<{ revision: number }>('restart-snapshot');
    assert.equal(snapshot.status, 'found');
    if (snapshot.status === 'found') assert.equal(snapshot.data.revision, 9);

    // A server commit may have happened immediately before process loss. Until a
    // verified idempotent acknowledgement is received, the local item must remain.
    const afterInterruptedAck = await listOfflineMutations('offline-test-owner');
    assert.ok(afterInterruptedAck);
    assert.equal(afterInterruptedAck.mutations.length, 1);

    await clearOfflineMutation('restart-entry');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: createFakeIndexedDb(databases),
    });
    const afterDurableAck = await listOfflineMutations('offline-test-owner');
    assert.ok(afterDurableAck);
    assert.equal(afterDurableAck.mutations.length, 0);
  } finally {
    if (originalDescriptor) Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('aborted offline queue write is not visible after reopening the database', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const databases = new Map<string, FakeOfflineDatabaseState>();
  const fault = { failNextWrite: true };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: createFakeIndexedDb(databases, fault),
  });

  try {
    const { enqueueOfflineMutation } = await import('../src/lib/offlineSync');
    await assert.rejects(enqueueOfflineMutation(offlineMutationFixture('aborted-entry')));
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: createFakeIndexedDb(databases),
    });
    const recovered = await listOfflineMutations('offline-test-owner');
    assert.ok(recovered);
    assert.equal(recovered.mutations.length, 0, 'aborted transaction must not leak a partially written row');
  } finally {
    if (originalDescriptor) Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});


test('trusted offline receipt verification requires an allow-listed Ed25519 issuer and authoritative matching record', async () => {
  const pair = generateKeyPairSync('ed25519');
  const payload = {
    schema_version: 1 as const,
    issuer_id: 'recursive-earth-server',
    key_id: 'server-key-2026-01',
    audience: 'recursive-earth-offline-sync',
    receipt_id: 'receipt-291-001',
    owner_user_id: 'offline-test-owner',
    transaction_id: 'transaction-291-001',
    request_fingerprint: 'a'.repeat(64),
    operation: 'descendant.create',
    endpoint: '/api/descendants',
    method: 'POST' as const,
    status: 'committed' as const,
    commit_revision: 42,
    committed_at: '2026-12-17T15:00:00.000Z',
  };
  const envelope = {
    ...payload,
    signature: signReceipt(null, serializeOfflineReceiptForSignature(payload), pair.privateKey).toString('base64url'),
  };
  const context = {
    actor_id: payload.owner_user_id,
    transaction_id: payload.transaction_id,
    request_fingerprint: payload.request_fingerprint,
    operation: payload.operation,
    endpoint: payload.endpoint,
    method: payload.method,
    audience: payload.audience,
  };
  const keys = new Map([[
    payload.key_id,
    { issuer_id: payload.issuer_id, public_key: pair.publicKey },
  ]]);

  const verified = await verifyTrustedOfflineReceipt(envelope, context, keys, async (id) => {
    assert.equal(id, payload.receipt_id);
    return envelope;
  });
  assert.equal(verified.ok, true);
});

test('trusted offline receipt verification rejects actor, audience, issuer and key mismatches', async () => {
  const pair = generateKeyPairSync('ed25519');
  const payload = {
    schema_version: 1 as const,
    issuer_id: 'recursive-earth-server',
    key_id: 'server-key-2026-02',
    audience: 'recursive-earth-offline-sync',
    receipt_id: 'receipt-291-002',
    owner_user_id: 'offline-test-owner',
    transaction_id: 'transaction-291-002',
    request_fingerprint: 'b'.repeat(64),
    operation: 'descendant.evolve',
    endpoint: '/api/descendants/descendant-1/evolve',
    method: 'PATCH' as const,
    status: 'committed' as const,
    commit_revision: 43,
    committed_at: '2026-12-17T15:01:00.000Z',
  };
  const envelope = {
    ...payload,
    signature: signReceipt(null, serializeOfflineReceiptForSignature(payload), pair.privateKey).toString('base64url'),
  };
  const context = {
    actor_id: payload.owner_user_id,
    transaction_id: payload.transaction_id,
    request_fingerprint: payload.request_fingerprint,
    operation: payload.operation,
    endpoint: payload.endpoint,
    method: payload.method,
    audience: payload.audience,
  };
  const keys = new Map([[
    payload.key_id,
    { issuer_id: payload.issuer_id, public_key: pair.publicKey },
  ]]);
  const lookup = async () => envelope;

  const wrongActor = await verifyTrustedOfflineReceipt(
    envelope, { ...context, actor_id: 'another-account' }, keys, lookup,
  );
  assert.deepEqual(wrongActor, { ok: false, reason: 'request_binding_mismatch' });

  const wrongAudience = await verifyTrustedOfflineReceipt(
    envelope, { ...context, audience: 'another-application' }, keys, lookup,
  );
  assert.deepEqual(wrongAudience, { ok: false, reason: 'request_binding_mismatch' });

  const unknownKey = await verifyTrustedOfflineReceipt(envelope, context, new Map(), lookup);
  assert.deepEqual(unknownKey, { ok: false, reason: 'unknown_issuer_or_key' });

  const wrongIssuer = new Map([[
    payload.key_id,
    { issuer_id: 'untrusted-issuer', public_key: pair.publicKey },
  ]]);
  const issuerMismatch = await verifyTrustedOfflineReceipt(envelope, context, wrongIssuer, lookup);
  assert.deepEqual(issuerMismatch, { ok: false, reason: 'unknown_issuer_or_key' });
});

test('trusted offline receipt verification fails closed for tampering and unavailable authoritative storage', async () => {
  const pair = generateKeyPairSync('ed25519');
  const payload = {
    schema_version: 1 as const,
    issuer_id: 'recursive-earth-server',
    key_id: 'server-key-2026-03',
    audience: 'recursive-earth-offline-sync',
    receipt_id: 'receipt-291-003',
    owner_user_id: 'offline-test-owner',
    transaction_id: 'transaction-291-003',
    request_fingerprint: 'c'.repeat(64),
    operation: 'descendant.create',
    endpoint: '/api/descendants',
    method: 'POST' as const,
    status: 'committed' as const,
    commit_revision: 44,
    committed_at: '2026-12-17T15:02:00.000Z',
  };
  const signature = signReceipt(null, serializeOfflineReceiptForSignature(payload), pair.privateKey).toString('base64url');
  const envelope = { ...payload, signature };
  const context = {
    actor_id: payload.owner_user_id,
    transaction_id: payload.transaction_id,
    request_fingerprint: payload.request_fingerprint,
    operation: payload.operation,
    endpoint: payload.endpoint,
    method: payload.method,
    audience: payload.audience,
  };
  const keys = new Map([[
    payload.key_id,
    { issuer_id: payload.issuer_id, public_key: pair.publicKey },
  ]]);

  const missing = await verifyTrustedOfflineReceipt(envelope, context, keys, async () => null);
  assert.deepEqual(missing, { ok: false, reason: 'receipt_not_found' });

  const unavailable = await verifyTrustedOfflineReceipt(envelope, context, keys, async () => {
    throw new Error('receipt store unavailable');
  });
  assert.deepEqual(unavailable, { ok: false, reason: 'receipt_store_unavailable' });

  const corruptedRecord = { ...envelope, signature: (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1) };
  const badSignature = await verifyTrustedOfflineReceipt(
    corruptedRecord, context, keys, async () => corruptedRecord,
  );
  assert.deepEqual(badSignature, { ok: false, reason: 'invalid_signature' });

  const extraField = { ...envelope, public_key_url: 'https://attacker.invalid/key' };
  const malformed = await verifyTrustedOfflineReceipt(extraField, context, keys, async () => extraField);
  assert.deepEqual(malformed, { ok: false, reason: 'malformed_receipt' });
});
