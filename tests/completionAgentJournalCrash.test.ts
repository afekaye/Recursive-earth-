import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  claimCompletionTask,
  type CompletionTask,
  type CompletionTaskEvent,
} from '../server/completionAgent';
import { FileCompletionAgentJournal } from '../server/completionAgentJournal';

const digest = 'd'.repeat(64);
const task: CompletionTask = {
  task_id: 'crash-recovery-task',
  idempotency_key: 'crash-recovery-idempotency',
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

function event(value: CompletionTask, type: CompletionTaskEvent['event_type'], id: string): CompletionTaskEvent {
  return {
    event_id: id,
    task_id: value.task_id,
    task_revision: value.revision,
    event_type: type,
    actor: 'crash-test-worker',
    occurred_at: value.updated_at,
    details_digest: digest,
  };
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-crash-'));
  const journalPath = path.join(directory, 'completion.journal.json');
  return {
    directory,
    journalPath,
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

function runCrash(journalPath: string, crashPoint: 'after-temp-fsync' | 'after-rename'): Promise<number> {
  const moduleUrl = pathToFileURL(path.resolve('server/completionAgentJournal.ts')).href;
  const next = claimCompletionTask(task, 'crash-test-worker', 'crash-test-lease',
    '2026-12-16T00:01:00.000Z', 30_000);
  const source = `
    import fs from 'node:fs';
    import { FileCompletionAgentJournal } from ${JSON.stringify(moduleUrl)};
    import { claimCompletionTask } from ${JSON.stringify(pathToFileURL(path.resolve('server/completionAgent.ts')).href)};
    const [journalPath, crashPoint, taskRaw, eventRaw] = process.argv.slice(1);
    const task = JSON.parse(taskRaw);
    const event = JSON.parse(eventRaw);
    let tempFd = null;
    const io = new Proxy(fs, {
      get(target, property) {
        if (property === 'openSync') return (filePath, flags, mode) => {
          const fd = target.openSync(filePath, flags, mode);
          if (String(filePath).includes('.tmp.')) tempFd = fd;
          return fd;
        };
        if (property === 'fsyncSync') return (fd) => {
          if (crashPoint === 'after-temp-fsync' && fd === tempFd) process.exit(73);
          return target.fsyncSync(fd);
        };
        if (property === 'renameSync') return (from, to) => {
          const result = target.renameSync(from, to);
          if (crashPoint === 'after-rename') process.exit(74);
          return result;
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const journal = new FileCompletionAgentJournal(journalPath, io);
    await journal.commit(task.task_id, 0, task, event);
    process.exit(0);
  `;
  const nextEvent = event(next, 'leased', `event-${crashPoint}`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source,
      journalPath, crashPoint, JSON.stringify(next), JSON.stringify(nextEvent)],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === null) return reject(new Error('crash-test child terminated without an exit code'));
      if (code !== (crashPoint === 'after-temp-fsync' ? 73 : 74)) {
        return reject(new Error(`unexpected crash-test exit ${code}: ${stderr}`));
      }
      resolve(code);
    });
  });
}

for (const crashPoint of ['after-temp-fsync', 'after-rename'] as const) {
  test(`process termination ${crashPoint} leaves a valid old-or-new journal after restart`, async () => {
    const f = fixture();
    try {
      const initial = new FileCompletionAgentJournal(f.journalPath);
      await initial.createIfAbsent(task, event(task, 'created', `event-created-${crashPoint}`));
      await runCrash(f.journalPath, crashPoint);

      // A new adapter instance models a fresh process reopening the authoritative path.
      const reopened = new FileCompletionAgentJournal(f.journalPath);
      const restored = await reopened.getTask(task.task_id);
      const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
      assert.ok(restored, 'the committed task must remain readable');
      assert.equal(snapshot.snapshot_sha256.length, 64);
      assert.equal(snapshot.events.length, crashPoint === 'after-temp-fsync' ? 1 : 2);
      assert.equal(snapshot.journal_revision, crashPoint === 'after-temp-fsync' ? 1 : 2);
      assert.equal(restored.revision, crashPoint === 'after-temp-fsync' ? 0 : 1);
      assert.equal(restored.status, crashPoint === 'after-temp-fsync' ? 'queued' : 'leased');
      assert.equal(snapshot.events.at(-1).task_revision, restored.revision);
      assert.equal(fs.readdirSync(f.directory).some((name) => name.includes('.tmp.')), false);
      // A killed writer may leave its exclusive lock behind. Recovery is deliberately
      // not automatic: the read-only reopen must work while mutation remains blocked.
      assert.equal(fs.existsSync(`${f.journalPath}.lock`), true);
    } finally {
      f.cleanup();
    }
  });
}
