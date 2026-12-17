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


test('orphan-temp inspection is bounded, read-only, and suppressed while a lock exists', () => {
  const f = fixture();
  try {
    const journal = new FileCompletionAgentJournal(f.journalPath);
    const staleTemp = `${f.journalPath}.tmp.12345.0123456789abcdef01234567`;
    const freshTemp = `${f.journalPath}.tmp.12345.1123456789abcdef01234567`;
    const unrelated = `${f.journalPath}.tmp.12345.not-a-valid-token`;
    fs.writeFileSync(staleTemp, 'preserve-this-evidence');
    fs.writeFileSync(freshTemp, 'fresh');
    fs.writeFileSync(unrelated, 'unrelated');
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(staleTemp, old, old);

    const candidates = journal.inspectOrphanTempFiles();
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].path, staleTemp);
    assert.equal(candidates[0].sizeBytes, Buffer.byteLength('preserve-this-evidence'));
    assert.equal(fs.readFileSync(staleTemp, 'utf8'), 'preserve-this-evidence');
    assert.equal(fs.existsSync(freshTemp), true);
    assert.equal(fs.existsSync(unrelated), true);

    fs.writeFileSync(`${f.journalPath}.lock`, JSON.stringify({ token: 'owner-review-required' }));
    assert.deepEqual(journal.inspectOrphanTempFiles(), []);
    assert.equal(fs.existsSync(staleTemp), true);
  } finally {
    f.cleanup();
  }
});

test('post-rename read-back I/O failure is COMMIT_UNCERTAIN and lock remains held', async () => {
  const f = fixture();
  try {
    const seed = new FileCompletionAgentJournal(f.journalPath);
    await seed.createIfAbsent(base, makeEvent(base, 'created', 'event-recovery-seed'));
    let renamed = false;
    let failReadOnce = true;
    let readBackFd: number | null = null;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'renameSync') return (from: fs.PathLike, to: fs.PathLike) => {
          const result = target.renameSync(from, to);
          renamed = true;
          return result;
        };
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (renamed && String(filePath) === f.journalPath && flags === 'r') readBackFd = fd;
          return fd;
        };
        if (property === 'readSync') return (fd: number, ...args: unknown[]) => {
          if (renamed && failReadOnce && fd === readBackFd) {
            failReadOnce = false;
            throw Object.assign(new Error('injected post-rename read-back failure'), { code: 'EIO' });
          }
          return Reflect.apply(target.readSync, target, [fd, ...args]);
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
    // The renamed generation is readable, but the uncertain outcome keeps
    // the writer fence in place until an explicit Owner-reviewed recovery.
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), true);
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 1);
    await assert.rejects(
      reopened.createIfAbsent(base, makeEvent(base, 'created', 'event-recovery-blocked-writer')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'BUSY'
    );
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


test('primary transaction and lock-release failures are both preserved in a typed compound error', async () => {
  const f = fixture();
  try {
    const seed = new FileCompletionAgentJournal(f.journalPath);
    await seed.createIfAbsent(base, makeEvent(base, 'created', 'event-compound-seed'));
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
    const leased = leasedTask();
    const mismatchedEvent = {
      ...makeEvent(leased, 'leased', 'event-compound-primary'),
      occurred_at: '2026-12-16T00:01:01.000Z',
    };
    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).commit(
        base.task_id, 0, leased, mismatchedEvent
      ),
      (error: unknown) => {
        assert.ok(error instanceof CompletionJournalError);
        assert.equal(error.code, 'TRANSACTION_AND_LOCK_RELEASE_FAILED');
        assert.ok(error.failureDetails?.primaryError instanceof CompletionJournalError);
        assert.equal((error.failureDetails?.primaryError as CompletionJournalError).code, 'INVALID');
        assert.ok(error.failureDetails?.lockReleaseError instanceof CompletionJournalError);
        assert.equal((error.failureDetails?.lockReleaseError as CompletionJournalError).code, 'LOCK_RELEASE_FAILED');
        return true;
      }
    );
    assert.equal(fs.existsSync(lockPath), true);
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 0);
    await assert.rejects(
      reopened.createIfAbsent(base, makeEvent(base, 'created', 'event-compound-blocked')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'BUSY'
    );
  } finally {
    f.cleanup();
  }
});
