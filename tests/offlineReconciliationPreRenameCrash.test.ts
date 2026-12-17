import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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

function createMutation(store: RecursiveEarthStore, owner: EcosystemUser): OfflineMutation {
  return {
    id: 'offline-pre-rename-crash',
    owner_user_id: owner.id,
    transaction_id: 'offline-pre-rename-crash-tx',
    base_revision: store.getCurrentDescendantSyncRevision(),
    endpoint: '/api/descendants',
    method: 'POST',
    payload: {
      name: 'Pre-rename crash-window descendant',
      purpose: 'Verify that a process killed after temp-file fsync but before rename leaves primary state unchanged.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      permissions: { allow_fork: false, allow_export: false },
    },
    created_at: new Date(0).toISOString(),
    label: 'Pre-rename process-crash test',
  };
}

test('SIGKILL after temporary-file fsync but before rename leaves mutation unapplied and replayable', async () => {
  const fixture = createFixture('recursive-earth-offline-pre-rename-kill-');
  const { root, dataFile, backupRoot, store, owner } = fixture;
  const markerFile = join(root, 'child-paused-before-rename.marker');
  const readyFile = join(root, 'child-store-ready.marker');
  const continueFile = join(root, 'child-continue.marker');
  const mutation = createMutation(store, owner);
  const childPath = join(process.cwd(), 'tests/fixtures/offline-reconcile-pre-rename-child.mjs');
  const child = fork(childPath, [], {
    cwd: process.cwd(),
    execArgv: ['--import', 'tsx'],
    env: {
      ...process.env,
      RE_STATE_FILE: dataFile,
      RE_BACKUP_ROOT: backupRoot,
      RE_CRASH_MARKER_FILE: markerFile,
      RE_READY_MARKER_FILE: readyFile,
      RE_CONTINUE_FILE: continueFile,
      RE_OWNER_JSON: JSON.stringify(owner),
      RE_MUTATION_JSON: JSON.stringify(mutation),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  try {
    const deadline = Date.now() + 15000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`child exited before reaching pre-rename boundary: code=${child.exitCode}, signal=${child.signalCode}`);
      }
      await delay(20);
    }
    assert.equal(existsSync(readyFile), true, 'child startup and any migrations must finish first');
    const baselineRaw = readFileSync(dataFile, 'utf8');
    writeFileSync(continueFile, 'continue-to-reconciliation');
    while (!existsSync(markerFile) && Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`child exited before reaching pre-rename boundary: code=${child.exitCode}, signal=${child.signalCode}`);
      }
      await delay(20);
    }
    assert.equal(existsSync(markerFile), true, 'child must reach the post-fsync/pre-rename boundary');

    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.kill('SIGKILL');
    const termination = await exited;
    assert.equal(termination.signal, 'SIGKILL');

    // The flushed temporary file is not the commit point: the old primary file
    // must remain byte-for-byte authoritative until rename succeeds.
    assert.equal(readFileSync(dataFile, 'utf8'), baselineRaw);
    const interruptedState = JSON.parse(baselineRaw) as {
      descendants: Array<{ name: string }>;
      processed_tx_receipts: Array<{ transaction_id: string; actor_id: string }>;
    };
    assert.equal(
      interruptedState.descendants.some((item) => item.name === 'Pre-rename crash-window descendant'),
      false
    );
    assert.equal(
      interruptedState.processed_tx_receipts.some(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ),
      false
    );
    assert.equal(
      readdirSync(root).some((name) => name.startsWith('state.json.tmp.')),
      true,
      'SIGKILL should leave the unpublished temporary file for explicit recovery/cleanup consideration'
    );

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find((user) => user.id === owner.id)!;
    const replay = restarted.reconcileOfflineMutations([mutation], restartedOwner);
    assert.equal(replay.results[0]?.status, 'applied');

    const recovered = JSON.parse(readFileSync(dataFile, 'utf8')) as typeof interruptedState;
    assert.equal(
      recovered.descendants.filter((item) => item.name === 'Pre-rename crash-window descendant').length,
      1
    );
    assert.equal(
      recovered.processed_tx_receipts.filter(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ).length,
      1
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});
