import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  claimCompletionTask,
  saveCompletionCheckpoint,
  type CompletionTask,
  type CompletionTaskEvent,
} from '../server/completionAgent';
import {
  CompletionJournalError,
  FileCompletionAgentJournal,
} from '../server/completionAgentJournal';

const digest = 'b'.repeat(64);
const base: CompletionTask = {
  task_id: 'journal-task-1',
  idempotency_key: 'journal-idem-1',
  task_type: 'evidence.scan',
  payload_digest: digest,
  status: 'queued',
  attempt: 0,
  max_attempts: 3,
  revision: 0,
  created_at: '2026-12-16T00:00:00.000Z',
  updated_at: '2026-12-16T00:00:00.000Z',
  lease: null,
  checkpoint: null,
  owner_approval_required: false,
  owner_approval_reference: null,
};

function event(
  task: CompletionTask,
  eventType: CompletionTaskEvent['event_type'],
  eventId: string
): CompletionTaskEvent {
  return {
    event_id: eventId,
    task_id: task.task_id,
    task_revision: task.revision,
    event_type: eventType,
    actor: 'test-worker',
    occurred_at: task.updated_at,
    details_digest: digest,
  };
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-journal-'));
  const journalPath = path.join(directory, 'completion.journal.json');
  return {
    directory,
    journalPath,
    journal: new FileCompletionAgentJournal(journalPath),
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

test('journal commits task and creation event together and deduplicates an identical request', async () => {
  const f = fixture();
  try {
    assert.equal(await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-1')), 'created');
    assert.equal(await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-retry')), 'duplicate');
    const stored = await f.journal.getTask(base.task_id);
    assert.deepEqual(stored, base);
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.journal_revision, 1);
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].event_id, 'event-create-1');
  } finally {
    f.cleanup();
  }
});

test('reusing an idempotency key with a different payload is rejected', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-2'));
    const altered = { ...base, task_id: 'journal-task-2', payload_digest: 'c'.repeat(64) };
    await assert.rejects(
      f.journal.createIfAbsent(altered, event(altered, 'created', 'event-create-3')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CONFLICT'
    );
  } finally {
    f.cleanup();
  }
});

test('revision compare-and-swap commits one matching task/event revision and rejects stale writers', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-4'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    assert.equal(await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-lease-4')), 'committed');

    const stale = { ...leased, revision: 1, updated_at: '2026-12-16T00:01:01.000Z' };
    assert.equal(await f.journal.commit(base.task_id, 0, stale, event(stale, 'leased', 'event-stale-4')), 'conflict');

    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.journal_revision, 2);
    assert.equal(snapshot.tasks[base.task_id].revision, 1);
    assert.equal(snapshot.events.length, 2);
    assert.equal(snapshot.events[1].task_revision, 1);
  } finally {
    f.cleanup();
  }
});

test('checkpoint survives a new journal instance and event/task history remains consistent', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-5'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-lease-5'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-a', 'lease-a', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await f.journal.commit(
      base.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'event-checkpoint-5')
    );

    const reopened = new FileCompletionAgentJournal(f.journalPath);
    const restored = await reopened.getTask(base.task_id);
    assert.equal(restored?.revision, 2);
    assert.equal(restored?.checkpoint?.sequence, 1);
    assert.equal(restored?.checkpoint?.state_digest, digest);
    assert.equal(JSON.parse(fs.readFileSync(f.journalPath, 'utf8')).events.length, 3);
  } finally {
    f.cleanup();
  }
});

test('journal lock contention fails closed and never reclaims an existing lock', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(`${f.journalPath}.lock`, JSON.stringify({ token: 'unowned-test-lock' }), { mode: 0o600 });
    await assert.rejects(
      f.journal.createIfAbsent(base, event(base, 'created', 'event-lock-6')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'BUSY'
    );
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), true);
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});

test('corrupt snapshots are preserved and never replaced by an empty journal', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.journalPath, '{"format_version":1,"tasks":');
    await assert.rejects(
      f.journal.getTask(base.task_id),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    assert.equal(fs.readFileSync(f.journalPath, 'utf8'), '{"format_version":1,"tasks":');
  } finally {
    f.cleanup();
  }
});

test('worker commits cannot manufacture or change Owner approval', async () => {
  const f = fixture();
  try {
    const approvalGated = { ...base, owner_approval_required: true };
    await f.journal.createIfAbsent(approvalGated, event(approvalGated, 'created', 'event-create-7'));
    const leased = claimCompletionTask(approvalGated, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(approvalGated.task_id, 0, leased, event(leased, 'leased', 'event-lease-7'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-a', 'lease-a', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await f.journal.commit(
      approvalGated.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'event-checkpoint-7')
    );
    const forged = { ...checkpointed, owner_approval_reference: 'worker-invented-approval', revision: 3 };
    await assert.rejects(
      f.journal.commit(
        approvalGated.task_id, 2, forged, event(forged, 'checkpoint_saved', 'event-forged-7')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
  } finally {
    f.cleanup();
  }
});
