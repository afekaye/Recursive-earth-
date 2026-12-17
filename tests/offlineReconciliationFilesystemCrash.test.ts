import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import type { EcosystemUser, OfflineMutation } from '../src/types/recursiveEarth';

function createFixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dataFile = join(root, 'state.json');
  const backupRoot = join(root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  assert.ok(owner, 'seeded Owner fixture must exist');
  return { root, dataFile, backupRoot, store, owner };
}

function createMutation(store: RecursiveEarthStore, owner: EcosystemUser, suffix: string): OfflineMutation {
  return {
    id: `offline-fs-${suffix}`,
    owner_user_id: owner.id,
    transaction_id: `offline-fs-tx-${suffix}`,
    base_revision: store.getCurrentDescendantSyncRevision(),
    endpoint: '/api/descendants',
    method: 'POST',
    payload: {
      name: `Filesystem crash-window descendant ${suffix}`,
      purpose: 'Exercise the real atomic filesystem commit boundary in an isolated test directory.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      permissions: { allow_fork: false, allow_export: false },
    },
    created_at: new Date(0).toISOString(),
    label: `Filesystem crash-window test ${suffix}`,
  };
}

function readState(dataFile: string): {
  descendants: Array<{ id: string; name: string }>;
  processed_tx_receipts: Array<{ transaction_id: string; actor_id: string; descendant_id?: string }>;
} {
  return JSON.parse(readFileSync(dataFile, 'utf8'));
}

test('offline reconciliation rolls back after a real primary atomic rename failure and remains absent after restart', () => {
  const fixture = createFixture('recursive-earth-offline-real-primary-failure-');
  const { root, dataFile, backupRoot, store, owner } = fixture;
  const mutation = createMutation(store, owner, 'primary-failure');
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    fs.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        throw new Error('injected real primary rename failure');
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.reconcileOfflineMutations([mutation], owner);
    fs.renameSync = originalRename;

    assert.equal(injected, true, 'the real primary atomic rename must be intercepted');
    assert.equal(result.results[0]?.status, 'error');
    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const persisted = readState(dataFile);
    assert.equal(
      persisted.descendants.some((item) => item.name === 'Filesystem crash-window descendant primary-failure'),
      false,
      'failed primary commit must not leave the mutation on disk'
    );
    assert.equal(
      persisted.processed_tx_receipts.some((receipt) => receipt.transaction_id === mutation.transaction_id),
      false,
      'failed primary commit must not leave a success receipt on disk'
    );
    const restartedState = restarted as unknown as { state: ReturnType<typeof readState> };
    assert.equal(
      restartedState.state.processed_tx_receipts.some((receipt) => receipt.transaction_id === mutation.transaction_id),
      false,
      'a fresh store instance must not recover a receipt for the failed mutation'
    );
  } finally {
    fs.renameSync = originalRename;
    rmSync(root, { recursive: true, force: true });
  }
});

test('offline reconciliation survives a real .last-good rename failure because the primary state and receipt committed together', () => {
  const fixture = createFixture('recursive-earth-offline-real-shadow-failure-');
  const { root, dataFile, backupRoot, store, owner } = fixture;
  const mutation = createMutation(store, owner, 'shadow-failure');
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    fs.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
      if (!injected && String(newPath).endsWith('state.json.last-good')) {
        injected = true;
        throw new Error('injected real .last-good rename failure');
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.reconcileOfflineMutations([mutation], owner);
    fs.renameSync = originalRename;

    assert.equal(injected, true, 'the real .last-good atomic rename must be intercepted');
    assert.equal(result.results[0]?.status, 'applied');
    assert.match(result.results[0]?.message || '', /last-good backup promotion failed/i);

    const primary = readState(dataFile);
    const committed = primary.descendants.filter(
      (item) => item.name === 'Filesystem crash-window descendant shadow-failure'
    );
    const receipts = primary.processed_tx_receipts.filter(
      (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
    );
    assert.equal(committed.length, 1);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]?.descendant_id, committed[0]?.id);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedState = restarted as unknown as { state: ReturnType<typeof readState> };
    assert.equal(
      restartedState.state.descendants.filter(
        (item) => item.name === 'Filesystem crash-window descendant shadow-failure'
      ).length,
      1,
      'restart must load the committed primary state'
    );
    assert.equal(
      restartedState.state.processed_tx_receipts.filter(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ).length,
      1,
      'restart must load exactly one matching receipt'
    );
  } finally {
    fs.renameSync = originalRename;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a lost reconciliation response can be recovered by restart and idempotent replay without duplicate effects', () => {
  const fixture = createFixture('recursive-earth-offline-response-loss-');
  const { root, dataFile, backupRoot, store, owner } = fixture;
  const mutation = createMutation(store, owner, 'response-loss');

  try {
    // The store completes its real primary commit, but the caller intentionally
    // discards the response to model a connection loss after the commit point.
    store.reconcileOfflineMutations([mutation], owner);

    const committed = readState(dataFile);
    assert.equal(
      committed.descendants.filter(
        (item) => item.name === 'Filesystem crash-window descendant response-loss'
      ).length,
      1
    );
    assert.equal(
      committed.processed_tx_receipts.filter(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ).length,
      1
    );

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find((user) => user.role === 'owner')!;
    const replay = restarted.reconcileOfflineMutations([mutation], restartedOwner);
    assert.equal(replay.results[0]?.status, 'already_applied_idempotent');

    const afterReplay = readState(dataFile);
    assert.equal(
      afterReplay.descendants.filter(
        (item) => item.name === 'Filesystem crash-window descendant response-loss'
      ).length,
      1,
      'idempotent replay must not create a second descendant'
    );
    assert.equal(
      afterReplay.processed_tx_receipts.filter(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ).length,
      1,
      'idempotent replay must preserve exactly one receipt'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
