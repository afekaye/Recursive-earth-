import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  type CompletionTask,
  type CompletionTaskEvent,
} from '../server/completionAgent';
import { FileCompletionAgentJournal } from '../server/completionAgentJournal';

const digest = 'b'.repeat(64);
const base: CompletionTask = {
  task_id: 'journal-task-cas',
  idempotency_key: 'journal-idem-cas',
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

function event(task: CompletionTask, type: CompletionTaskEvent['event_type'], id: string): CompletionTaskEvent {
  return {
    event_id: id,
    task_id: task.task_id,
    task_revision: task.revision,
    event_type: type,
    actor: 'test-worker',
    occurred_at: task.updated_at,
    details_digest: digest,
  };
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-journal-concurrency-'));
  const journalPath = path.join(directory, 'completion.journal.json');
  return {
    directory,
    journalPath,
    journal: new FileCompletionAgentJournal(journalPath),
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

test('independent processes race one task revision and exactly one CAS mutation wins', async () => {
  const f = fixture();
  const gatePath = path.join(f.directory, 'cas-start-gate');
  const lifecycleUrl = pathToFileURL(path.resolve('server/completionAgent.ts')).href;
  const journalUrl = pathToFileURL(path.resolve('server/completionAgentJournal.ts')).href;
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-cas-seed'));
    const childSource = `
      import fs from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      import { FileCompletionAgentJournal, CompletionJournalError } from ${JSON.stringify(journalUrl)};
      import { claimCompletionTask } from ${JSON.stringify(lifecycleUrl)};
      const [journalPath, gatePath, taskRaw, worker, token, eventId] = process.argv.slice(1);
      const task = JSON.parse(taskRaw);
      const journal = new FileCompletionAgentJournal(journalPath);
      const deadline = Date.now() + 10000;
      while (!fs.existsSync(gatePath) && Date.now() < deadline) await delay(5);
      if (!fs.existsSync(gatePath)) throw new Error('parent did not release CAS gate');
      const next = claimCompletionTask(task, worker, token, '2026-12-16T00:01:00.000Z', 30000);
      const event = {
        event_id: eventId, task_id: next.task_id, task_revision: next.revision,
        event_type: 'leased', actor: worker, occurred_at: next.updated_at,
        details_digest: task.payload_digest
      };
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          const result = await journal.commit(task.task_id, task.revision, next, event);
          process.stdout.write(JSON.stringify({ result, worker }));
          process.exit(0);
        } catch (error) {
          if (error instanceof CompletionJournalError && error.code === 'BUSY') {
            await delay(10);
            continue;
          }
          throw error;
        }
      }
      throw new Error('journal remained busy beyond bounded CAS retry window');
    `;
    const launch = (worker: string, token: string, eventId: string) =>
      new Promise<{ result: string; worker: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource,
          f.journalPath, gatePath, JSON.stringify(base), worker, token, eventId],
        { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', (code) => {
          if (code !== 0) return reject(new Error(`CAS child exited ${code}: ${stderr}`));
          try { resolve(JSON.parse(stdout) as { result: string; worker: string }); }
          catch { reject(new Error(`CAS child returned invalid output: ${stdout}; ${stderr}`)); }
        });
      });

    const first = launch('worker-cas-a', 'lease-cas-a', 'event-cas-a');
    const second = launch('worker-cas-b', 'lease-cas-b', 'event-cas-b');
    fs.writeFileSync(gatePath, 'go');
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map((item) => item.result).sort(), ['committed', 'conflict']);
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.journal_revision, 2);
    assert.equal(snapshot.events.length, 2);
    assert.equal(snapshot.tasks[base.task_id].revision, 1);
    assert.equal(snapshot.tasks[base.task_id].status, 'leased');
    assert.equal(snapshot.events.filter((item: CompletionTaskEvent) => item.event_type === 'leased').length, 1);
  } finally {
    f.cleanup();
  }
});

test('independent processes claim different tasks without losing either task or event', async () => {
  const f = fixture();
  const gatePath = path.join(f.directory, 'different-task-start-gate');
  const lifecycleUrl = pathToFileURL(path.resolve('server/completionAgent.ts')).href;
  const journalUrl = pathToFileURL(path.resolve('server/completionAgentJournal.ts')).href;
  const secondTask: CompletionTask = {
    ...base,
    task_id: 'journal-task-different',
    idempotency_key: 'journal-idem-different',
  };
  try {
    await f.journal.createIfAbsent(base, event(base, 'created', 'event-different-seed-a'));
    await f.journal.createIfAbsent(secondTask, event(secondTask, 'created', 'event-different-seed-b'));
    const childSource = `
      import fs from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      import { FileCompletionAgentJournal, CompletionJournalError } from ${JSON.stringify(journalUrl)};
      import { claimCompletionTask } from ${JSON.stringify(lifecycleUrl)};
      const [journalPath, gatePath, taskRaw, worker, token, eventId] = process.argv.slice(1);
      const task = JSON.parse(taskRaw);
      const journal = new FileCompletionAgentJournal(journalPath);
      const deadline = Date.now() + 10000;
      while (!fs.existsSync(gatePath) && Date.now() < deadline) await delay(5);
      if (!fs.existsSync(gatePath)) throw new Error('parent did not release different-task gate');
      const next = claimCompletionTask(task, worker, token, '2026-12-16T00:01:00.000Z', 30000);
      const event = {
        event_id: eventId, task_id: next.task_id, task_revision: next.revision,
        event_type: 'leased', actor: worker, occurred_at: next.updated_at,
        details_digest: task.payload_digest
      };
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          const result = await journal.commit(task.task_id, task.revision, next, event);
          process.stdout.write(JSON.stringify({ result, taskId: task.task_id }));
          process.exit(0);
        } catch (error) {
          if (error instanceof CompletionJournalError && error.code === 'BUSY') {
            await delay(10);
            continue;
          }
          throw error;
        }
      }
      throw new Error('journal remained busy beyond bounded different-task retry window');
    `;
    const launch = (task: CompletionTask, worker: string, token: string, eventId: string) =>
      new Promise<{ result: string; taskId: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource,
          f.journalPath, gatePath, JSON.stringify(task), worker, token, eventId],
        { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', (code) => {
          if (code !== 0) return reject(new Error(`different-task child exited ${code}: ${stderr}`));
          try { resolve(JSON.parse(stdout) as { result: string; taskId: string }); }
          catch { reject(new Error(`different-task child returned invalid output: ${stdout}; ${stderr}`)); }
        });
      });

    const first = launch(base, 'worker-diff-a', 'lease-diff-a', 'event-diff-a');
    const second = launch(secondTask, 'worker-diff-b', 'lease-diff-b', 'event-diff-b');
    fs.writeFileSync(gatePath, 'go');
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map((item) => item.result), ['committed', 'committed']);
    const snapshot = JSON.parse(fs.readFileSync(f.journalPath, 'utf8'));
    assert.equal(snapshot.journal_revision, 4);
    assert.equal(snapshot.events.length, 4);
    assert.equal(snapshot.tasks[base.task_id].revision, 1);
    assert.equal(snapshot.tasks[secondTask.task_id].revision, 1);
    assert.equal(snapshot.events.filter((item: CompletionTaskEvent) => item.event_type === 'leased').length, 2);
  } finally {
    f.cleanup();
  }
});
