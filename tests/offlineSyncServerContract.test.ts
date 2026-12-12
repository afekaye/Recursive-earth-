import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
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

async function postThroughExpress(store: StoreType, batch: OfflineMutation[]) {
  const app = express();
  app.use(express.json());
  app.post('/api/sync/reconcile', (req, res) => {
    sendOfflineSyncReconcileResponse(store, req.body.mutations, actor, res);
  });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sync/reconcile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mutations: batch }),
    });
    return { status: response.status, body: await response.json() as unknown };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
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
  const store = { reconcileOfflineMutations: () => payload } as unknown as StoreType;
  const captured = capture(payload);
  sendOfflineSyncReconcileResponse(store, mutations, actor, captured.response);
  assert.equal(captured.status, 200);
  assert.deepEqual(captured.body, payload);
});

test('corruption-blocked store marks reconciliation as a persistence failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-offline-blocked-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: path.join(dir, 'state.json'), backupRoot: path.join(dir, 'backups') });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    (store as unknown as { persistenceBlockedOnCorruption: boolean }).persistenceBlockedOnCorruption = true;
    const base = store.getCurrentDescendantSyncRevision();
    const mutation = {
      id: 'blocked-one', transaction_id: 'tx-blocked-one', endpoint: '/api/descendants', method: 'POST',
      base_revision: base, created_at: '2026-12-12T00:00:00.000Z', label: 'Blocked mutation',
      payload: { name: 'Must Remain Queued', purpose: 'blocked persistence contract test' },
    } as OfflineMutation;
    const captured = capture(undefined);
    sendOfflineSyncReconcileResponse(store, [mutation], owner, captured.response);
    assert.equal(captured.status, 409);
    const result = captured.body as {
      persistence_failed?: boolean;
      results: Array<{ status: string; persistence_failed?: boolean; message: string }>;
    };
    assert.equal(result.persistence_failed, true, JSON.stringify(result));
    assert.equal(result.results[0].status, 'error');
    assert.equal(result.results[0].persistence_failed, true);
    assert.match(result.results[0].message, /persistence is blocked/);
    assert.equal(store.listDescendantsForUser(owner).some(descendant => descendant.name === 'Must Remain Queued'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Express HTTP listener emits a real 409 response with mixed acknowledgements', async () => {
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
  const response = await postThroughExpress(store, mutations);
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, payload);
});

test('Express HTTP listener keeps ordinary revision conflicts at 200', async () => {
  const payload = {
    results: [{ id: 'one', transaction_id: 'tx-one', status: 'conflict_review', message: 'Revision conflict', current_revision: 7 }],
    current_revision: 7,
  };
  const store = { reconcileOfflineMutations: () => payload } as unknown as StoreType;
  const response = await postThroughExpress(store, mutations);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, payload);
});

test('offline reconciliation route adapter returns an empty successful acknowledgement for an empty batch', () => {
  const payload = { results: [], current_revision: 1 };
  const store = { reconcileOfflineMutations: () => payload } as unknown as StoreType;
  const captured = capture(payload);
  sendOfflineSyncReconcileResponse(store, [], actor, captured.response);
  assert.equal(captured.status, 200);
  assert.deepEqual(captured.body, payload);
});

test('session revocation is acknowledged only after the primary state durably contains it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-session-revoke-'));
  const options = { dataFile: path.join(dir, 'state.json'), backupRoot: path.join(dir, 'backups') };
  try {
    const store = new RecursiveEarthStore(options);
    assert.equal(store.revokeSession('durable-session-id'), true);
    assert.equal(store.isSessionRevoked('durable-session-id'), true);

    const restarted = new RecursiveEarthStore(options);
    assert.equal(restarted.isSessionRevoked('durable-session-id'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('blocked persistence rejects session revocation without exposing an in-memory-only logout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-session-revoke-blocked-'));
  const options = { dataFile: path.join(dir, 'state.json'), backupRoot: path.join(dir, 'backups') };
  try {
    const store = new RecursiveEarthStore(options);
    (store as unknown as { persistenceBlockedOnCorruption: boolean }).persistenceBlockedOnCorruption = true;

    assert.equal(store.revokeSession('blocked-session-id'), false);
    assert.equal(store.isSessionRevoked('blocked-session-id'), false);

    const restarted = new RecursiveEarthStore(options);
    assert.equal(restarted.isSessionRevoked('blocked-session-id'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
