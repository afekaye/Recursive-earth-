import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  claimCompletionTask,
  finishCompletionTask,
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


function canonicalTest(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Test canonical value is not JSON serializable');
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalTest).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalTest(record[key])}`).join(',')}}`;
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


test('independent processes serialize concurrent idempotent task creation', async () => {
  const f = fixture();
  const gatePath = path.join(f.directory, 'start-gate');
  const moduleUrl = pathToFileURL(path.resolve('server/completionAgentJournal.ts')).href;
  const taskJson = JSON.stringify(base);
  const eventJson = JSON.stringify(event(base, 'created', 'event-cross-process'));
  const childSource = `
    import fs from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    import { FileCompletionAgentJournal, CompletionJournalError } from ${JSON.stringify(moduleUrl)};
    const [journalPath, gatePath, taskRaw, eventRaw] = process.argv.slice(1);
    const task = JSON.parse(taskRaw);
    const event = JSON.parse(eventRaw);
    const journal = new FileCompletionAgentJournal(journalPath);
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(gatePath) && Date.now() < deadline) await delay(5);
    if (!fs.existsSync(gatePath)) throw new Error('parent did not release start gate');
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const result = await journal.createIfAbsent(task, event);
        process.stdout.write(JSON.stringify({ result }));
        process.exit(0);
      } catch (error) {
        if (error instanceof CompletionJournalError && error.code === 'BUSY') {
          await delay(10);
          continue;
        }
        throw error;
      }
    }
    throw new Error('journal remained busy beyond bounded retry window');
  `;
  const launch = () => new Promise<{ result: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource,
      f.journalPath, gatePath, taskJson, eventJson], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(`journal child exited ${code}: ${stderr}`));
      try { resolve(JSON.parse(stdout) as { result: string }); }
      catch { reject(new Error(`journal child returned invalid output: ${stdout}; ${stderr}`)); }
    });
  });

  try {
    const first = launch();
    const second = launch();
    fs.writeFileSync(gatePath, 'go');
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map((item) => item.result).sort(), ['created', 'duplicate']);
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.journal_revision, 1);
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].event_id, 'event-cross-process');
    assert.equal(Object.keys(snapshot.tasks).length, 1);
  } finally {
    f.cleanup();
  }
});


test('partial snapshot write failure preserves the prior committed journal', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-fault-write-seed'));
    const before = fs.readFileSync(f.journalPath);
    let tempFd: number | null = null;
    let tempWrites = 0;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          if (String(filePath).includes('.tmp.')) throw Object.assign(new Error('injected temp open failure'), { code: 'EIO' });
          return target.openSync(filePath, flags, mode);
        };
        if (property === 'writeSync') return (fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number) => {
          if (tempFd === fd) {
            tempWrites += 1;
            if (tempWrites === 1) return target.writeSync(fd, buffer, offset, Math.max(1, length - 1));
            throw Object.assign(new Error('injected partial-write failure'), { code: 'EIO' });
          }
          return target.writeSync(fd, buffer, offset, length);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    // A second adapter with an injected temp-open failure exercises pre-write cleanup.
    const openFailure = new FileCompletionAgentJournal(f.journalPath, io);
    await assert.rejects(openFailure.commit(
      base.task_id, 0,
      claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000),
      event(claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000), 'leased', 'event-fault-open')
    ));
    assert.deepEqual(fs.readFileSync(f.journalPath), before);
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), false);
    assert.equal(fs.readdirSync(f.directory).some((name) => name.includes('.tmp.')), false);

    // Target the snapshot descriptor, allow a partial write, then fail its continuation.
    const partialIo = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (String(filePath).includes('.tmp.')) tempFd = fd;
          return fd;
        };
        if (property === 'writeSync') return (fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number) => {
          if (fd === tempFd) {
            tempWrites += 1;
            if (tempWrites === 1) return target.writeSync(fd, buffer, offset, Math.max(1, length - 1));
            throw Object.assign(new Error('injected partial-write failure'), { code: 'EIO' });
          }
          return target.writeSync(fd, buffer, offset, length);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    tempWrites = 0;
    await assert.rejects(new FileCompletionAgentJournal(f.journalPath, partialIo).commit(
      base.task_id, 0,
      claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000),
      event(claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000), 'leased', 'event-fault-partial')
    ));
    assert.deepEqual(fs.readFileSync(f.journalPath), before);
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), false);
    assert.equal(fs.readdirSync(f.directory).some((name) => name.includes('.tmp.')), false);
  } finally {
    f.cleanup();
  }
});

test('snapshot fsync and rename failures preserve the old authoritative revision', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-fault-fsync-seed'));
    const before = fs.readFileSync(f.journalPath);
    let tempFd: number | null = null;
    const fsyncIo = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (String(filePath).includes('.tmp.')) tempFd = fd;
          return fd;
        };
        if (property === 'fsyncSync') return (fd: number) => {
          if (fd === tempFd) throw Object.assign(new Error('injected snapshot fsync failure'), { code: 'EIO' });
          return target.fsyncSync(fd);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    await assert.rejects(new FileCompletionAgentJournal(f.journalPath, fsyncIo).commit(
      base.task_id, 0,
      claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000),
      event(claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000), 'leased', 'event-fault-fsync')
    ));
    assert.deepEqual(fs.readFileSync(f.journalPath), before);

    const renameIo = new Proxy(fs, {
      get(target, property) {
        if (property === 'renameSync') return () => { throw Object.assign(new Error('injected rename failure'), { code: 'EIO' }); };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    await assert.rejects(new FileCompletionAgentJournal(f.journalPath, renameIo).commit(
      base.task_id, 0,
      claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000),
      event(claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000), 'leased', 'event-fault-rename')
    ));
    assert.deepEqual(fs.readFileSync(f.journalPath), before);
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), false);
  } finally {
    f.cleanup();
  }
});

test('directory fsync failure is reported as uncertain after readable rename commit', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-fault-dir-seed'));
    let directoryFd: number | null = null;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (flags === 'r' && String(filePath) === f.directory) directoryFd = fd;
          return fd;
        };
        if (property === 'fsyncSync') return (fd: number) => {
          if (fd === directoryFd) throw Object.assign(new Error('injected directory fsync failure'), { code: 'EIO' });
          return target.fsyncSync(fd);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;
    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).commit(
        base.task_id, 0,
        claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000),
        event(claimCompletionTask(base, 'fault-worker', 'fault-lease', '2026-12-16T00:01:00.000Z', 30_000), 'leased', 'event-fault-dir-sync')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'COMMIT_UNCERTAIN'
    );
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 1);
    assert.equal(JSON.parse(fs.readFileSync(f.journalPath, 'utf8')).events.length, 2);
  } finally {
    f.cleanup();
  }
});


test('journal adapter rejects checkpoint sequence jumps from direct callers', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-transition-create'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-transition-lease'));
    const forged = {
      ...leased,
      revision: 2,
      updated_at: '2026-12-16T00:01:01.000Z',
      checkpoint: { sequence: 2, state_digest: digest, created_at: '2026-12-16T00:01:01.000Z' },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, forged, event(forged, 'checkpoint_saved', 'event-transition-gap')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.revision, 1);
  } finally {
    f.cleanup();
  }
});

test('journal adapter rejects lease renewal that changes worker ownership', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-renewal-create'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-renewal-lease'));
    const forged = {
      ...leased,
      revision: 2,
      updated_at: '2026-12-16T00:01:01.000Z',
      lease: {
        ...leased.lease!,
        token: 'lease-forged',
        expires_at: '2026-12-16T00:02:00.000Z',
      },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, forged, event(forged, 'lease_renewed', 'event-renewal-forged')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.lease?.token, 'lease-a');
  } finally {
    f.cleanup();
  }
});


test('journal adapter rejects direct claims with leases beyond the 15-minute bound', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-lease-bound-create'));
    const forged = {
      ...base,
      status: 'leased' as const,
      attempt: 1,
      revision: 1,
      updated_at: '2026-12-16T00:01:00.000Z',
      lease: {
        owner: 'worker-a',
        token: 'lease-a',
        acquired_at: '2026-12-16T00:01:00.000Z',
        expires_at: '2026-12-16T00:17:00.001Z',
      },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 0, forged, event(forged, 'leased', 'event-lease-bound-forged')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.status, 'queued');
  } finally {
    f.cleanup();
  }
});

test('journal adapter rejects lease renewal after expiry and overlong renewal windows', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-renew-bound-create'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-renew-bound-lease'));
    const overlong = {
      ...leased,
      revision: 2,
      updated_at: '2026-12-16T00:01:01.000Z',
      lease: { ...leased.lease!, expires_at: '2026-12-16T00:16:01.001Z' },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, overlong, event(overlong, 'lease_renewed', 'event-renew-bound-long')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    const afterExpiry = {
      ...leased,
      revision: 2,
      updated_at: '2026-12-16T00:01:31.000Z',
      lease: { ...leased.lease!, expires_at: '2026-12-16T00:02:00.000Z' },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, afterExpiry, event(afterExpiry, 'lease_renewed', 'event-renew-bound-expired')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.revision, 1);
  } finally {
    f.cleanup();
  }
});


test('snapshot read stays on the opened descriptor when the pathname is replaced', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-read-descriptor'));
    const displacedPath = `${f.journalPath}.displaced`;
    let replaced = false;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (!replaced && String(filePath) === f.journalPath && flags === 'r') {
            replaced = true;
            target.renameSync(f.journalPath, displacedPath);
            target.writeFileSync(f.journalPath, '{"replacement":"not-the-open-inode"}');
          }
          return fd;
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;

    const reader = new FileCompletionAgentJournal(f.journalPath, io);
    assert.deepEqual(await reader.getTask(base.task_id), base);
    assert.equal(replaced, true);
    assert.equal(fs.readFileSync(displacedPath, 'utf8').includes('"journal_revision":1'), true);
  } finally {
    f.cleanup();
  }
});

test('snapshot read enforces the byte limit if the opened file grows after fstat', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-read-growth'));
    let grew = false;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'fstatSync') return (fd: number) => {
          const stat = target.fstatSync(fd);
          if (!grew) {
            grew = true;
            target.appendFileSync(f.journalPath, Buffer.alloc(32 * 1024 * 1024 + 1));
          }
          return stat;
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;

    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).getTask(base.task_id),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'LIMIT'
    );
    assert.equal(grew, true);
    assert.equal(fs.statSync(f.journalPath).size > 32 * 1024 * 1024, true);
  } finally {
    f.cleanup();
  }
});


test('journal rejects unbounded or control-character event actors', async () => {
  const f = fixture();
  try {
    const oversizedActor = { ...event(base, 'created', 'event-actor-long'), actor: 'a'.repeat(129) };
    await assert.rejects(
      f.journal.createIfAbsent(base, oversizedActor),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    const controlActor = { ...event(base, 'created', 'event-actor-control'), actor: 'worker\nforged' };
    await assert.rejects(
      f.journal.createIfAbsent(base, controlActor),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});

test('journal requires creation and transition events to match task timestamps', async () => {
  const f = fixture();
  try {
    const mismatchedCreate = {
      ...event(base, 'created', 'event-create-time-mismatch'),
      occurred_at: '2026-12-16T00:00:01.000Z',
    };
    await assert.rejects(
      f.journal.createIfAbsent(base, mismatchedCreate),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-create-time-valid'));

    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    const mismatchedTransition = {
      ...event(leased, 'leased', 'event-lease-time-mismatch'),
      occurred_at: '2026-12-16T00:01:01.000Z',
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 0, leased, mismatchedTransition),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.revision, 0);
  } finally {
    f.cleanup();
  }
});

test('terminal task transition is rejected at or after the lease expiry instant', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-terminal-expiry-create'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-terminal-expiry-lease'));
    const expiredTerminal = {
      ...leased,
      status: 'failed' as const,
      revision: 2,
      updated_at: '2026-12-16T00:01:30.000Z',
      lease: null,
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, expiredTerminal, event(expiredTerminal, 'failed', 'event-terminal-expired')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.status, 'leased');
  } finally {
    f.cleanup();
  }
});


test('directory-fsync COMMIT_UNCERTAIN retains the lock and fences subsequent writers', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-uncertain-fence-seed'));
    let directoryFd: number | null = null;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath: fs.PathLike, flags: string, mode?: number) => {
          const fd = target.openSync(filePath, flags, mode);
          if (flags === 'r' && String(filePath) === f.directory) directoryFd = fd;
          return fd;
        };
        if (property === 'fsyncSync') return (fd: number) => {
          if (fd === directoryFd) {
            throw Object.assign(new Error('injected directory fsync uncertainty'), { code: 'EIO' });
          }
          return target.fsyncSync(fd);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof fs;

    const firstLease = claimCompletionTask(base, 'uncertain-worker', 'uncertain-lease',
      '2026-12-16T00:01:00.000Z', 30_000);
    await assert.rejects(
      new FileCompletionAgentJournal(f.journalPath, io).commit(
        base.task_id, 0, firstLease, event(firstLease, 'leased', 'event-uncertain-fence-commit')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'COMMIT_UNCERTAIN'
    );

    assert.equal(fs.existsSync(`${f.journalPath}.lock`), true);
    const reopened = new FileCompletionAgentJournal(f.journalPath);
    assert.equal((await reopened.getTask(base.task_id))?.revision, 1);

    const secondLease = { ...firstLease, updated_at: '2026-12-16T00:01:01.000Z' };
    await assert.rejects(
      reopened.commit(
        base.task_id, 1, secondLease, event(secondLease, 'leased', 'event-uncertain-fence-retry')
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'BUSY'
    );
    assert.equal(fs.existsSync(`${f.journalPath}.lock`), true);
    assert.equal(JSON.parse(fs.readFileSync(f.journalPath, 'utf8')).journal_revision, 2);
  } finally {
    f.cleanup();
  }
});

test('journal adapter rejects checkpoints at and after the lease expiry instant', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-checkpoint-expiry-create'));
    const leased = claimCompletionTask(base, 'worker-a', 'lease-a', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(base.task_id, 0, leased, event(leased, 'leased', 'event-checkpoint-expiry-lease'));

    const atExpiry = {
      ...leased,
      revision: 2,
      updated_at: '2026-12-16T00:01:30.000Z',
      checkpoint: {
        sequence: 1,
        state_digest: digest,
        created_at: '2026-12-16T00:01:30.000Z',
      },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, atExpiry, event(atExpiry, 'checkpoint_saved', 'event-checkpoint-at-expiry')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );

    const afterExpiry = {
      ...atExpiry,
      updated_at: '2026-12-16T00:01:30.001Z',
      checkpoint: { ...atExpiry.checkpoint!, created_at: '2026-12-16T00:01:30.001Z' },
    };
    await assert.rejects(
      f.journal.commit(base.task_id, 1, afterExpiry, event(afterExpiry, 'checkpoint_saved', 'event-checkpoint-after-expiry')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    const unchanged = await f.journal.getTask(base.task_id);
    assert.equal(unchanged?.revision, 1);
    assert.equal(unchanged?.checkpoint, null);
    assert.equal(unchanged?.lease?.token, 'lease-a');
  } finally {
    f.cleanup();
  }
});


test('idempotent replay conflicts when the Owner approval policy differs', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-approval-policy-seed'));
    const altered = {
      ...base,
      task_id: 'journal-task-approval-policy-replay',
      owner_approval_required: true,
    };
    await assert.rejects(
      f.journal.createIfAbsent(altered, event(altered, 'created', 'event-approval-policy-replay')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CONFLICT'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.owner_approval_required, false);
    assert.equal(await f.journal.getTask(altered.task_id), null);
  } finally {
    f.cleanup();
  }
});

test('new tasks cannot carry a pre-populated Owner approval reference', async () => {
  const f = fixture();
  try {
    const forged = {
      ...base,
      owner_approval_required: true,
      owner_approval_reference: 'caller-supplied-approval',
    };
    await assert.rejects(
      f.journal.createIfAbsent(forged, event(forged, 'created', 'event-forged-approval-create')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});

test('duplicate idempotency key does not bypass full task or event validation', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-validation-seed'));
    const malformedTask = {
      ...base,
      task_id: 'journal-task-malformed-replay',
      max_attempts: 0,
    };
    await assert.rejects(
      f.journal.createIfAbsent(malformedTask, event(malformedTask, 'created', 'event-malformed-replay')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );

    const malformedEvent = {
      ...event({ ...base, task_id: 'journal-task-malformed-event' }, 'created', 'event-malformed-event'),
      actor: 'invalid\nactor',
    };
    const validCandidate = { ...base, task_id: 'journal-task-malformed-event' };
    await assert.rejects(
      f.journal.createIfAbsent(validCandidate, malformedEvent),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.revision, 0);
  } finally {
    f.cleanup();
  }
});


test('idempotent replay conflicts when the bounded retry policy differs', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-retry-policy-seed'));
    const altered = {
      ...base,
      task_id: 'journal-task-retry-policy-replay',
      max_attempts: 5,
    };
    await assert.rejects(
      f.journal.createIfAbsent(altered, event(altered, 'created', 'event-retry-policy-replay')),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CONFLICT'
    );
    assert.equal((await f.journal.getTask(base.task_id))?.max_attempts, 3);
  } finally {
    f.cleanup();
  }
});


test('journal rejects accessor-backed task data without invoking getters', async () => {
  const f = fixture();
  let getterCalls = 0;
  try {
    const accessorTask = { ...base };
    Object.defineProperty(accessorTask, 'task_type', {
      enumerable: true,
      configurable: true,
      get() {
        getterCalls += 1;
        return 'evidence.scan';
      },
    });
    await assert.rejects(
      f.journal.createIfAbsent(accessorTask, event(base, 'created', 'event-accessor-task')),
    );
    assert.equal(getterCalls, 0);
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});

test('journal rejects custom prototypes and toJSON hooks before persistence', async () => {
  const f = fixture();
  try {
    const customPrototypeTask = Object.assign(Object.create({ inherited: true }), base);
    await assert.rejects(
      f.journal.createIfAbsent(customPrototypeTask, event(base, 'created', 'event-custom-prototype')),
    );

    const hookedTask = { ...base, task_id: 'journal-task-tojson' } as CompletionTask & { toJSON?: () => unknown };
    hookedTask.toJSON = () => ({ ...hookedTask, payload_digest: '0'.repeat(64) });
    await assert.rejects(
      f.journal.createIfAbsent(hookedTask, event(hookedTask, 'created', 'event-tojson-hook')),
    );
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});

test('journal rejects sparse arrays in otherwise JSON-shaped task metadata', async () => {
  const f = fixture();
  try {
    const sparse = new Array(2);
    sparse[1] = 'value';
    const candidate = { ...base, task_id: 'journal-task-sparse', metadata: sparse } as CompletionTask;
    await assert.rejects(
      f.journal.createIfAbsent(candidate, event(candidate, 'created', 'event-sparse-array')),
    );
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});


test('journal preserves exact Unicode identifier identity without normalization', async () => {
  const f = fixture();
  try {
    const composed = '\u00e9';
    const decomposed = 'e\u0301';
    const first = {
      ...base,
      task_id: `unicode-task-${composed}`,
      idempotency_key: `unicode-idem-${composed}`,
    };
    const second = {
      ...base,
      task_id: `unicode-task-${decomposed}`,
      idempotency_key: `unicode-idem-${decomposed}`,
    };
    assert.notEqual(first.task_id, second.task_id);
    assert.notEqual(first.idempotency_key, second.idempotency_key);

    await f.journal.createIfAbsent(first, event(first, 'created', `unicode-event-${composed}`));
    await f.journal.createIfAbsent(second, event(second, 'created', `unicode-event-${decomposed}`));

    assert.deepEqual(await f.journal.getTask(first.task_id), first);
    assert.deepEqual(await f.journal.getTask(second.task_id), second);

    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.events.length, 2);
    assert.equal(snapshot.events[0].event_id, `unicode-event-${composed}`);
    assert.equal(snapshot.events[1].event_id, `unicode-event-${decomposed}`);

    const caseVariant = {
      ...base,
      task_id: 'unicode-case-Task',
      idempotency_key: 'unicode-case-key',
    };
    const lowerVariant = {
      ...base,
      task_id: 'unicode-case-task',
      idempotency_key: 'unicode-case-key-lower',
    };
    await f.journal.createIfAbsent(caseVariant, event(caseVariant, 'created', 'unicode-case-event-A'));
    await f.journal.createIfAbsent(lowerVariant, event(lowerVariant, 'created', 'unicode-case-event-a'));

    const confusableLatin = {
      ...base,
      task_id: 'unicode-confusable-a',
      idempotency_key: 'unicode-confusable-latin',
    };
    const confusableCyrillic = {
      ...base,
      task_id: 'unicode-confusable-\u0430',
      idempotency_key: 'unicode-confusable-cyrillic',
    };
    await f.journal.createIfAbsent(confusableLatin, event(confusableLatin, 'created', 'unicode-confusable-event-latin'));
    await f.journal.createIfAbsent(confusableCyrillic, event(confusableCyrillic, 'created', 'unicode-confusable-event-cyrillic'));

    const duplicateEventTask = {
      ...base,
      task_id: 'unicode-duplicate-event-task',
      idempotency_key: 'unicode-duplicate-event-key',
    };
    await assert.rejects(
      f.journal.createIfAbsent(
        duplicateEventTask,
        event(duplicateEventTask, 'created', `unicode-event-${composed}`)
      ),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal(await f.journal.getTask(duplicateEventTask.task_id), null);
  } finally {
    f.cleanup();
  }
});


test('journal rejects malformed event identifiers and actors without normalization', async () => {
  const f = fixture();
  try {
    const invalidEventId = event(base, 'created', 'event-\ud800-invalid');
    await assert.rejects(
      f.journal.createIfAbsent(base, invalidEventId),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    const invalidActor = { ...event(base, 'created', 'event-invalid-actor'), actor: 'actor\u007f' };
    await assert.rejects(
      f.journal.createIfAbsent(base, invalidActor),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CORRUPT'
    );
    assert.equal(fs.existsSync(f.journalPath), false);
  } finally {
    f.cleanup();
  }
});


test('journal rejects a checksummed snapshot whose final task status contradicts its event history', async () => {
  const f = fixture();
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-status-replay-seed'));
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8')) as Record<string, any>;
    snapshot.tasks[base.task_id].status = 'blocked';
    delete snapshot.snapshot_sha256;
    snapshot.snapshot_sha256 = crypto.createHash('sha256').update(canonicalTest(snapshot), 'utf8').digest('hex');
    fs.writeFileSync(f.journalPath, JSON.stringify(snapshot));
    await assert.rejects(
      f.journal.getTask(base.task_id),
      (error: unknown) => error instanceof CompletionJournalError &&
        error.code === 'CORRUPT' &&
        /Final task status/.test(error.message)
    );
  } finally {
    f.cleanup();
  }
});


test('Owner approval is a separate verified CAS transaction with actor provenance and atomic event', async () => {
  const f = fixture();
  try {
    const gated = { ...base, owner_approval_required: true };
    await f.journal.createIfAbsent(gated, event(gated, 'created', 'event-owner-create'));
    const leased = claimCompletionTask(gated, 'worker-a', 'lease-owner', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(gated.task_id, 0, leased, event(leased, 'leased', 'event-owner-lease'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-a', 'lease-owner', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await f.journal.commit(
      gated.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'event-owner-checkpoint')
    );

    const verifier = async (proof: unknown, task: CompletionTask) => {
      if (proof !== 'valid-one-use-step-up') return null;
      return {
        approval_reference: 'approval-ref-1',
        actor_id: 'verified-owner-1',
        session_reference: 'owner-session-ref-1',
        step_up_reference: 'step-up-receipt-1',
        policy_version: 'completion-approval-v1',
        task_id: task.task_id,
        task_type: task.task_type,
        payload_digest: task.payload_digest,
        task_revision: task.revision,
        action: 'approve' as const,
        verified_at: '2026-12-16T00:01:02.000Z',
      };
    };
    const ownerJournal = new FileCompletionAgentJournal(f.journalPath, fs, verifier);
    assert.equal(await ownerJournal.commitOwnerApproval(
      gated.task_id, 2, 'valid-one-use-step-up', 'event-owner-approved'
    ), 'committed');

    const approved = await ownerJournal.getTask(gated.task_id);
    assert.equal(approved?.revision, 3);
    assert.equal(approved?.owner_approval_reference, 'approval-ref-1');
    assert.equal(approved?.status, 'leased');
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    const approvalEvent = snapshot.events.at(-1);
    assert.equal(approvalEvent.event_type, 'owner_approved');
    assert.equal(approvalEvent.actor, 'verified-owner-1');
    assert.equal(approvalEvent.task_revision, 3);
    assert.equal(JSON.stringify(snapshot).includes('valid-one-use-step-up'), false);

    const completed = finishCompletionTask(
      approved!, 'worker-a', 'lease-owner', '2026-12-16T00:01:03.000Z'
    );
    assert.equal(await ownerJournal.commit(
      gated.task_id, 3, completed, event(completed, 'succeeded', 'event-owner-success')
    ), 'committed');
    assert.equal((await ownerJournal.getTask(gated.task_id))?.status, 'succeeded');
  } finally {
    f.cleanup();
  }
});

test('Owner approval fails closed without a verifier or when step-up proof is rejected', async () => {
  const f = fixture();
  try {
    const gated = { ...base, owner_approval_required: true };
    await f.journal.createIfAbsent(gated, event(gated, 'created', 'event-owner-no-verifier-create'));
    const leased = claimCompletionTask(gated, 'worker-a', 'lease-owner', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(gated.task_id, 0, leased, event(leased, 'leased', 'event-owner-no-verifier-lease'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-a', 'lease-owner', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await f.journal.commit(
      gated.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'event-owner-no-verifier-checkpoint')
    );
    await assert.rejects(
      f.journal.commitOwnerApproval(gated.task_id, 2, 'unverified', 'event-owner-no-verifier'),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    const rejectingVerifier = async () => null;
    const rejectingJournal = new FileCompletionAgentJournal(f.journalPath, fs, rejectingVerifier);
    await assert.rejects(
      rejectingJournal.commitOwnerApproval(gated.task_id, 2, 'replayed-or-invalid', 'event-owner-rejected'),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'INVALID'
    );
    assert.equal((await f.journal.getTask(gated.task_id))?.owner_approval_reference, null);
    assert.equal(JSON.parse(fs.readFileSync(f.journalPath, 'utf8')).events.some(
      (item: CompletionTaskEvent) => item.event_type === 'owner_approved'
    ), false);
  } finally {
    f.cleanup();
  }
});

test('Owner approval rejects stale task revision or mismatched payload scope without mutation', async () => {
  const f = fixture();
  try {
    const gated = { ...base, owner_approval_required: true };
    await f.journal.createIfAbsent(gated, event(gated, 'created', 'event-owner-scope-create'));
    const leased = claimCompletionTask(gated, 'worker-a', 'lease-owner', '2026-12-16T00:01:00.000Z', 30_000);
    await f.journal.commit(gated.task_id, 0, leased, event(leased, 'leased', 'event-owner-scope-lease'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-a', 'lease-owner', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await f.journal.commit(
      gated.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'event-owner-scope-checkpoint')
    );
    const staleVerifier = async (_proof: unknown, task: CompletionTask) => ({
      approval_reference: 'approval-stale',
      actor_id: 'verified-owner-1',
      session_reference: 'owner-session-ref-1',
      step_up_reference: 'step-up-receipt-1',
      policy_version: 'completion-approval-v1',
      task_id: task.task_id,
      task_type: task.task_type,
      payload_digest: 'c'.repeat(64),
      task_revision: task.revision - 1,
      action: 'approve' as const,
      verified_at: '2026-12-16T00:01:02.000Z',
    });
    const staleJournal = new FileCompletionAgentJournal(f.journalPath, fs, staleVerifier);
    await assert.rejects(
      staleJournal.commitOwnerApproval(gated.task_id, 2, 'proof', 'event-owner-stale'),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CONFLICT'
    );
    assert.equal((await f.journal.getTask(gated.task_id))?.revision, 2);
    assert.equal((await f.journal.getTask(gated.task_id))?.owner_approval_reference, null);
  } finally {
    f.cleanup();
  }
});


test('Owner step-up references are consumed once in the same atomic journal snapshot', async () => {
  const f = fixture();
  try {
    const first = { ...base, task_id: 'approval-task-first', idempotency_key: 'approval-idem-first', owner_approval_required: true };
    const second = { ...base, task_id: 'approval-task-second', idempotency_key: 'approval-idem-second', owner_approval_required: true };
    await f.journal.createIfAbsent(first, event(first, 'created', 'approval-first-created'));
    await f.journal.createIfAbsent(second, event(second, 'created', 'approval-second-created'));

    async function leaseAndCheckpoint(task: CompletionTask, suffix: string): Promise<void> {
      const leased = claimCompletionTask(task, 'worker-a', 'lease-' + suffix, '2026-12-16T00:01:00.000Z', 30_000);
      await f.journal.commit(task.task_id, 0, leased, event(leased, 'leased', 'approval-' + suffix + '-leased'));
      const checkpointed = saveCompletionCheckpoint(
        leased, 'worker-a', 'lease-' + suffix, 1, digest, '2026-12-16T00:01:01.000Z'
      );
      await f.journal.commit(
        task.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'approval-' + suffix + '-checkpoint')
      );
    }
    await leaseAndCheckpoint(first, 'first');
    await leaseAndCheckpoint(second, 'second');

    const verifier = async (_proof: unknown, task: CompletionTask) => ({
      approval_reference: 'approval-ref-' + task.task_id,
      actor_id: 'verified-owner-1',
      session_reference: 'owner-session-ref-1',
      step_up_reference: 'single-use-step-up-credential',
      policy_version: 'completion-approval-v1',
      task_id: task.task_id,
      task_type: task.task_type,
      payload_digest: task.payload_digest,
      task_revision: task.revision,
      action: 'approve' as const,
      verified_at: '2026-12-16T00:01:02.000Z',
    });
    const ownerJournal = new FileCompletionAgentJournal(f.journalPath, fs, verifier);
    assert.equal(await ownerJournal.commitOwnerApproval(
      first.task_id, 2, 'first-proof', 'approval-first-consumed'
    ), 'committed');
    await assert.rejects(
      ownerJournal.commitOwnerApproval(second.task_id, 2, 'replayed-proof', 'approval-second-replay'),
      (error: unknown) => error instanceof CompletionJournalError && error.code === 'CONFLICT'
    );

    assert.equal((await ownerJournal.getTask(first.task_id))?.owner_approval_reference, 'approval-ref-' + first.task_id);
    assert.equal((await ownerJournal.getTask(second.task_id))?.owner_approval_reference, null);
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(Object.keys(snapshot.consumed_step_up_references).length, 1);
    assert.equal(snapshot.consumed_step_up_references[crypto.createHash('sha256')
      .update(canonicalTest({ step_up_reference: 'single-use-step-up-credential' }), 'utf8').digest('hex')],
      'approval-first-consumed');
    assert.equal(JSON.stringify(snapshot).includes('single-use-step-up-credential'), false);
  } finally {
    f.cleanup();
  }
});


test('pre-rename journal failure leaves a read-only verified step-up proof retryable', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-approval-retry-'));
  const journalPath = path.join(directory, 'completion.journal.json');
  let failSnapshotWrite = false;
  const failingIo = new Proxy(fs, {
    get(target, property, receiver) {
      if (property === 'writeSync') {
        return (fd: number, data: NodeJS.ArrayBufferView, ...args: unknown[]) => {
          if (failSnapshotWrite && Buffer.isBuffer(data) &&
              data.toString('utf8').includes('consumed_step_up_references')) {
            failSnapshotWrite = false;
            throw Object.assign(new Error('injected pre-rename snapshot write failure'), { code: 'EIO' });
          }
          return (target.writeSync as (...values: unknown[]) => number)(fd, data, ...args);
        };
      }
      return Reflect.get(target, property, receiver);
    },
  }) as typeof fs;
  let verificationCalls = 0;
  const verifier = async (_proof: unknown, task: CompletionTask) => {
    // Read-only: the same credential can be re-verified until the journal atomically consumes it.
    verificationCalls += 1;
    return {
      approval_reference: 'retryable-approval-ref',
      actor_id: 'verified-owner-retry',
      session_reference: 'owner-session-retry',
      step_up_reference: 'retryable-step-up-reference',
      policy_version: 'completion-approval-v1',
      task_id: task.task_id,
      task_type: task.task_type,
      payload_digest: task.payload_digest,
      task_revision: task.revision,
      action: 'approve' as const,
      verified_at: '2026-12-16T00:01:02.000Z',
    };
  };
  try {
    const approvalTask = {
      ...base,
      owner_approval_required: true,
    };
    const setup = new FileCompletionAgentJournal(journalPath);
    await setup.createIfAbsent(approvalTask, event(approvalTask, 'created', 'retry-approval-created'));
    const leased = claimCompletionTask(approvalTask, 'worker-retry', 'lease-retry', '2026-12-16T00:01:00.000Z', 30_000);
    await setup.commit(approvalTask.task_id, 0, leased, event(leased, 'leased', 'retry-approval-leased'));
    const checkpointed = saveCompletionCheckpoint(
      leased, 'worker-retry', 'lease-retry', 1, digest, '2026-12-16T00:01:01.000Z'
    );
    await setup.commit(approvalTask.task_id, 1, checkpointed, event(checkpointed, 'checkpoint_saved', 'retry-approval-checkpoint'));

    const journal = new FileCompletionAgentJournal(journalPath, failingIo, verifier);
    failSnapshotWrite = true;
    await assert.rejects(
      journal.commitOwnerApproval(approvalTask.task_id, 2, 'same-one-use-proof', 'retry-approval-event'),
      (error: unknown) => error instanceof Error && error.message.includes('injected pre-rename snapshot write failure')
    );
    assert.equal(verificationCalls, 1);
    assert.equal((await journal.getTask(approvalTask.task_id))?.owner_approval_reference, null);
    assert.equal(JSON.parse(fs.readFileSync(journalPath, 'utf8')).consumed_step_up_references &&
      Object.keys(JSON.parse(fs.readFileSync(journalPath, 'utf8')).consumed_step_up_references).length, 0);

    assert.equal(await journal.commitOwnerApproval(
      approvalTask.task_id, 2, 'same-one-use-proof', 'retry-approval-event'
    ), 'committed');
    assert.equal(verificationCalls, 2);
    assert.equal((await journal.getTask(approvalTask.task_id))?.owner_approval_reference, 'retryable-approval-ref');
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(journalPath, 'utf8')).consumed_step_up_references).length, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
