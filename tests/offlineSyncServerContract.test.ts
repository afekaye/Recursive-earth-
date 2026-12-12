import assert from 'node:assert/strict';
import test from 'node:test';
import { sendOfflineSyncReconcileResponse } from '../server/offlineSyncRoute.ts';
import type { RecursiveEarthStore } from '../server/store.ts';
import type { EcosystemUser, OfflineMutation } from '../src/types/recursiveEarth.ts';

const actor = { id: 'owner-test', email: 'owner@example.test', role: 'owner' } as EcosystemUser;
const mutations = [{ id: 'one', endpoint: '/api/descendants', method: 'POST', payload: {}, created_at: '2026-12-12T00:00:00.000Z', label: 'one' }] as OfflineMutation[];

function capture(result: unknown) {
  let statusCode = 0;
  let body: unknown;
  const response = {
    status(code: number) { statusCode = code; return this; },
    json(value: unknown) { body = value; return this; },
  };
  return { response, get status() { return statusCode; }, get body() { return body; } };
}

test('offline reconciliation route adapter returns 409 with complete per-item acknowledgements on persistence failure', () => {
  const payload = {
    results: [
      { id: 'one', transaction_id: 'tx-one', status: 'error', message: 'Persistence failed', current_revision: 7, persistence_failed: true },
      { id: 'two', transaction_id: 'tx-two', status: 'applied', message: 'Committed', current_revision: 8 },
    ],
    current_revision: 8,
    persistence_failed: true,
    audit_warning: 'Audit summary warning',
  };
  const store = { reconcileOfflineMutations: () => payload } as unknown as RecursiveEarthStore;
  const captured = capture(payload);
  sendOfflineSyncReconcileResponse(store, mutations, actor, captured.response);
  assert.equal(captured.status, 409);
  assert.deepEqual(captured.body, payload);
});

test('offline reconciliation route adapter keeps non-persistence conflicts on HTTP 200', () => {
  const payload = {
    results: [{ id: 'one', transaction_id: 'tx-one', status: 'conflict_review', message: 'Revision conflict', current_revision: 7 }],
    current_revision: 7,
  };
  const store = { reconcileOfflineMutations: () => payload } as unknown as RecursiveEarthStore;
  const captured = capture(payload);
  sendOfflineSyncReconcileResponse(store, mutations, actor, captured.response);
  assert.equal(captured.status, 200);
  assert.deepEqual(captured.body, payload);
});
