import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendOfflineSyncReconcileResponse } from '../server/offlineSyncRoute.ts';
import type { RecursiveEarthStore as StoreType } from '../server/store.ts';
import type { EcosystemUser, OfflineMutation } from '../src/types/recursiveEarth.ts';

// Isolate the store module singleton before importing it in this test process.
const singletonSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-offline-route-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(singletonSandbox, { recursive: true, force: true }));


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
  const store = { reconcileOfflineMutations: () => payload } as unknown as StoreType;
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

test('store reports a mixed batch when one mutation cannot persist and a later mutation commits', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-offline-mixed-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: path.join(dir, 'state.json'), backupRoot: path.join(dir, 'backups') });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    let writes = 0;
    Object.defineProperty(store, 'persistToDisk', {
      configurable: true,
      value: function (this: { lastPersistError: string | null }) {
        writes += 1;
        this.lastPersistError = writes === 1 ? 'injected disk-full failure' : null;
      },
    });
    const base = store.getCurrentDescendantSyncRevision();
    const makeMutation = (id: string, name: string) => ({
      id, transaction_id: 'tx-' + id, endpoint: '/api/descendants', method: 'POST',
      base_revision: base, created_at: '2026-12-12T00:00:00.000Z', label: name,
      payload: { name, purpose: 'isolated offline reconciliation test', sector_id: '20000000-0000-4000-8000-000000000004' },
    }) as OfflineMutation;
    const result = store.reconcileOfflineMutations([
      makeMutation('failed-first', 'Failed First'),
      makeMutation('committed-second', 'Committed Second'),
    ], owner);
    process.stderr.write('[offline-reconcile-store-result] ' + JSON.stringify(result) + '\\n');
    assert.equal(result.persistence_failed, true, JSON.stringify(result));
    assert.equal(result.results[0].status, 'error');
    assert.equal(result.results[0].persistence_failed, true);
    assert.match(result.results[0].message, /injected disk-full failure/);
    assert.equal(result.results[1].status, 'applied');
    const names = store.listDescendantsForUser(owner).map(descendant => descendant.name);
    assert.equal(names.includes('Failed First'), false, 'failed mutation must roll back in-memory state');
    assert.equal(names.includes('Committed Second'), true, 'later successful mutation must remain committed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
