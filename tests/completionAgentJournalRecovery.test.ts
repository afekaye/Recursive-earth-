import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  claimCompletionTask,
  type CompletionTask,
  type CompletionTaskEvent,
} from '../server/completionAgent';
import {
  CompletionJournalError,
  FileCompletionAgentJournal,
} from '../server/completionAgentJournal';

const digest = 'e'.repeat(64);
const base: CompletionTask = {
  task_id: 'journal-recovery-task',
  idempotency_key: 'journal-recovery-idempotency',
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

function makeEvent(task: CompletionTask, type: CompletionTaskEvent['event_type'], id: string): CompletionTaskEvent {
  return {
    event_id: id,
    task_id: task.task_id,
    task_revision: task.revision,
    event_type: type,
    actor: 'recovery-test-worker',
    occurred_at: task.updated_at,
    details_digest: digest,
  };
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-journal-recovery-'));
  const journalPath = path.join(directory, 'completion.journal.json');
  return {
    directory,
    journalPath,
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

function leasedTask(): CompletionTask {
  return claimCompletionTask(base, 'recovery-test-worker', 'recovery-test-lease',
    '2026-12-16T00:01:00.000Z', 30_000);
}

test('post-rename read-back I/O failure is COMMIT_UNCERTAIN and lock is released', async () => {
  const f = fixture();
  try {
    const seed = new FileCompletionAgentJournal(f.journalPath);
    await seed.createIfAbsent(base, makeEvent(base, 'created', 'event-recovery-seed'));
    let renamed = false;
    let failReadOnce = true;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'renameSync') return (from: fs.PathLike, to: fs.PathLike) => {
          const result = target.renameSync(from, to);
          renamed = true;
          return result;
        };
        if (property === 'readFileSync') return (filePath: fs.PathOrFileDescriptor, options?: BufferEncoding | { encoding?: BufferEncoding | null; flag?: string }) => {
          if (renamed && failReadOnce && String(filePath) === f.journalPath) {
            failReadOnce = false;
            throw Object.assign(new Error('injected post-rename read-back failure'), { code: 'EIO' });
          }
          return Reflect.apply(target.readFileSync, target, [filePath, options]);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;

    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).commit(
        base.task_id, 0, leasedTask(), makeEvent(leasedTask(), 'leased', 'event-recovery-readback')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'COMMIT_UNCERTAIN'
    );
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), false);
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 1);
  } finally {
    f.cleanup();
  }
});

test('lock unlink failure is surfaced after commit and does not hide the readable snapshot', async () => {
  const f = fixture();
  try {
    const seed = new FileCompletionAgentJournal(f.journalPath);
    await seed.createIfAbsent(base, makeEvent(base, 'created', 'event-lock-release-seed'));
    const lockPath = `${f.journalPath}.lock`;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'unlinkSync') return (filePath: fs.PathLike) => {
          if (String(filePath) === lockPath) {
            throw Object.assign(new Error('injected lock unlink failure'), { code: 'EIO' });
          }
          return target.unlinkSync(filePath);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;

    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).commit(
        base.task_id, 0, leasedTask(), makeEvent(leasedTask(), 'leased', 'event-lock-release')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'LOCK_RELEASE_FAILED'
    );
    assert.equal(fs.existsSync(lockPath), true);
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 1);
  } finally {
    f.cleanup();
  }
});
