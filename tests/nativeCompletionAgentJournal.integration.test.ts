import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import {
  claimCompletionTask,
  finishCompletionTask,
  saveCompletionCheckpoint,
  type CompletionTask,
  type CompletionTaskEvent,
} from '../server/completionAgent.ts';
import { CompletionJournalError, FileCompletionAgentJournal } from '../server/completionAgentJournal.ts';

const digest = 'd'.repeat(64);
const addon = loadNativeReceiptDescriptorAddon();

const base: CompletionTask = {
  task_id: 'native-journal-task',
  idempotency_key: 'native-journal-idem',
  task_type: 'evidence.scan',
  payload_digest: digest,
  status: 'queued',
  attempt: 0,
  max_attempts: 3,
  revision: 0,
  created_at: '2026-12-17T00:00:00.000Z',
  updated_at: '2026-12-17T00:00:00.000Z',
  lease: null,
  checkpoint: null,
  owner_approval_required: true,
  owner_approval_reference: null,
};

function event(task: CompletionTask, eventType: CompletionTaskEvent['event_type'], eventId: string): CompletionTaskEvent {
  return {
    event_id: eventId,
    task_id: task.task_id,
    task_revision: task.revision,
    event_type: eventType,
    actor: 'native-test-worker',
    occurred_at: task.updated_at,
    details_digest: digest,
  };
}

const verifier = async (_proof: unknown, task: CompletionTask) => ({
  approval_reference: 'native-approval-ref',
  actor_id: 'native-owner-verified',
  session_reference: 'native-owner-session',
  step_up_reference: 'native-step-up-receipt',
  policy_version: 'completion-approval-v1',
  task_id: task.task_id,
  task_type: task.task_type,
  payload_digest: task.payload_digest,
  task_revision: task.revision,
  action: 'approve' as const,
  verified_at: '2026-12-17T00:01:02.000Z',
});

test('native completion journal never calls legacy pathname lock read/removal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-journal-'));
  const directory = addon.openTrusted(root);
  try {
    const journalPath = path.join(root, 'completion.journal.json');
    const nativeOnlyIo = new Proxy(fs, {
      get(target, property) {
        if (property === 'readFileSync' || property === 'unlinkSync') {
          return () => { throw new Error(`legacy pathname lock operation is forbidden in native mode: ${String(property)}`); };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    const journal = new FileCompletionAgentJournal(journalPath, nativeOnlyIo, verifier, directory);
    await journal.createIfAbsent(base, event(base, 'created', 'native-event-created'));
    const leased = claimCompletionTask(base, 'worker-native', 'native-lease', '2026-12-17T00:01:00.000Z', 30_000);
    assert.equal(await journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'native-event-leased')), 'committed');
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-native', 'native-lease', 1, digest, '2026-12-17T00:01:01.000Z'
    );
    assert.equal(await journal.commit(
      base.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'native-event-checkpoint')
    ), 'committed');
    assert.equal(await journal.commitOwnerApproval(
      base.task_id, 2, 'one-use-proof', 'native-event-owner-approved'
    ), 'committed');
    const approved = await journal.getTask(base.task_id);
    const completed = finishCompletionTask(approved!, 'worker-native', 'native-lease', '2026-12-17T00:01:03.000Z');
    assert.equal(await journal.commit(
      base.task_id, 3, completed, event(completed, 'succeeded', 'native-event-succeeded')
    ), 'committed');

    const reopenedDirectory = addon.openTrusted(root);
    try {
      const reopened = new FileCompletionAgentJournal(journalPath, fs, verifier, reopenedDirectory);
      assert.equal((await reopened.getTask(base.task_id))?.status, 'succeeded');
      assert.equal(fs.existsSync(path.join(root, 'completion.journal.json.lock')), false);
      assert.deepEqual(fs.readdirSync(root).filter(name => name.includes('.tmp.')), []);
    } finally {
      reopenedDirectory.close();
    }
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native journal remains anchored to its retained directory after pathname parent replacement', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-journal-parent-'));
  const statePath = path.join(parent, 'state');
  const movedPath = path.join(parent, 'state-moved');
  const attackerPath = path.join(parent, 'attacker');
  fs.mkdirSync(statePath, { mode: 0o700 });
  fs.mkdirSync(attackerPath, { mode: 0o700 });
  const directory = addon.openTrusted(statePath);
  try {
    const journalPath = path.join(statePath, 'completion.journal.json');
    const journal = new FileCompletionAgentJournal(journalPath, fs, verifier, directory);
    fs.renameSync(statePath, movedPath);
    fs.symlinkSync(attackerPath, statePath);

    await journal.createIfAbsent(base, event(base, 'created', 'native-parent-replaced-created'));
    assert.equal(fs.existsSync(path.join(movedPath, 'completion.journal.json')), true);
    assert.equal(fs.existsSync(path.join(attackerPath, 'completion.journal.json')), false);
    assert.equal(fs.existsSync(path.join(movedPath, 'completion.journal.json.lock')), false);
  } finally {
    directory.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('native directory-inode flock blocks competing journal adapters and releases on close', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-journal-lock-'));
  const firstDirectory = addon.openTrusted(root);
  const secondDirectory = addon.openTrusted(root);
  try {
    firstDirectory.lockExclusive();
    assert.throws(() => firstDirectory.lockExclusive(), { code: 'EBUSY' });
    const journal = new FileCompletionAgentJournal(
      path.join(root, 'completion.journal.json'), fs, verifier, secondDirectory
    );
    await assert.rejects(
      journal.createIfAbsent(base, event(base, 'created', 'native-lock-contention')),
      (error: unknown) => error instanceof Error && 'code' in error &&
        ((error as CompletionJournalError).code === 'BUSY' || (error as NodeJS.ErrnoException).code === 'EBUSY')
    );
    // Closing the retained capability releases the kernel lock, including crash-style teardown.
    firstDirectory.close();

    assert.equal(await journal.createIfAbsent(base, event(base, 'created', 'native-lock-retry')), 'created');
    assert.equal(fs.existsSync(path.join(root, 'completion.journal.json.lock')), false);
    secondDirectory.lockExclusive();
    secondDirectory.unlock();
  } finally {
    firstDirectory.close();
    secondDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
