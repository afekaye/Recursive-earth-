import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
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

function createMutation(store: RecursiveEarthStore, owner: EcosystemUser): OfflineMutation {
  return {
    id: 'offline-child-process-crash',
    owner_user_id: owner.id,
    transaction_id: 'offline-child-process-crash-tx',
    base_revision: store.getCurrentDescendantSyncRevision(),
    endpoint: '/api/descendants',
    method: 'POST',
    payload: {
      name: 'Child process crash-window descendant',
      purpose: 'Verify recovery after the committing process is forcibly terminated before response delivery.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      permissions: { allow_fork: false, allow_export: false },
    },
    created_at: new Date(0).toISOString(),
    label: 'Child process crash-window test',
  };
}

test('a SIGKILL after primary commit but before response delivery recovers one mutation and one receipt', async () => {
  const fixture = createFixture('recursive-earth-offline-child-kill-');
  const { root, dataFile, backupRoot, store, owner } = fixture;
  const mutation = createMutation(store, owner);
  const childPath = join(process.cwd(), 'tests/fixtures/offline-reconcile-commit-child.mjs');
  const child = fork(childPath, [], {
    cwd: process.cwd(),
    execArgv: ['--import', 'tsx'],
    env: {
      ...process.env,
      RE_STATE_FILE: dataFile,
      RE_BACKUP_ROOT: backupRoot,
      RE_OWNER_JSON: JSON.stringify(owner),
      RE_MUTATION_JSON: JSON.stringify(mutation),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  try {
    const committed = await new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('child did not report the completed primary commit')), 15000);
      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on('message', (message) => {
        if ((message as { type?: string })?.type === 'primary-commit-returned') {
          clearTimeout(timeout);
          resolve(true);
        }
      });
      child.once('exit', (code, signal) => {
        if (code !== null && code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`child exited before commit marker: code=${code}, signal=${signal}`));
        }
      });
    });
    assert.equal(committed, true);

    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.kill('SIGKILL');
    const termination = await exited;
    assert.equal(termination.signal, 'SIGKILL', 'the OS must forcibly terminate the committing child');

    const committedState = JSON.parse(readFileSync(dataFile, 'utf8')) as {
      descendants: Array<{ id: string; name: string }>;
      processed_tx_receipts: Array<{ transaction_id: string; actor_id: string; descendant_id?: string }>;
    };
    const descendants = committedState.descendants.filter(
      (item) => item.name === 'Child process crash-window descendant'
    );
    const receipts = committedState.processed_tx_receipts.filter(
      (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
    );
    assert.equal(descendants.length, 1);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]?.descendant_id, descendants[0]?.id);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find((user) => user.id === owner.id)!;
    const replay = restarted.reconcileOfflineMutations([mutation], restartedOwner);
    assert.equal(replay.results[0]?.status, 'already_applied_idempotent');

    const afterReplay = JSON.parse(readFileSync(dataFile, 'utf8')) as typeof committedState;
    assert.equal(
      afterReplay.descendants.filter((item) => item.name === 'Child process crash-window descendant').length,
      1
    );
    assert.equal(
      afterReplay.processed_tx_receipts.filter(
        (receipt) => receipt.transaction_id === mutation.transaction_id && receipt.actor_id === owner.id
      ).length,
      1
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});
