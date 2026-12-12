import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  IsolatedReceiptJournal,
  JournalCorruptionError,
} from '../server/isolatedReceiptJournalPrototype.ts';

type StateMarker = {
  transaction_id: string;
  actor_id: string;
  request_fingerprint: string;
  state_commit_id: string;
};

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-receipt-recovery-prototype-'));
  const journalPath = path.join(root, 'journal', 'transactions.log');
  const statePath = path.join(root, 'state', 'commits.json');
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const readState = (): StateMarker[] =>
    fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) as StateMarker[] : [];
  const writeState = (markers: StateMarker[]) => {
    const temporary = statePath + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(markers), { mode: 0o600 });
    const fd = fs.openSync(temporary, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, statePath);
  };
  return {
    root,
    journalPath,
    journal: new IsolatedReceiptJournal(journalPath),
    readState,
    writeState,
  };
}

const fingerprint = 'a'.repeat(64);
const identity = {
  transaction_id: 'recovery-tx',
  actor_id: 'synthetic-owner',
  request_fingerprint: fingerprint,
};

async function recover(
  journal: IsolatedReceiptJournal,
  readState: () => StateMarker[],
): Promise<'committed' | 'aborted' | 'blocked'> {
  const found = await journal.lookup(identity.transaction_id);
  const latest = found.latest;
  if (!latest) return 'blocked';
  if (latest.actor_id !== identity.actor_id || latest.request_fingerprint !== identity.request_fingerprint) {
    return 'blocked';
  }
  if (latest.status === 'COMMITTED') {
    const marker = readState().find((item) => item.transaction_id === identity.transaction_id);
    return marker && marker.actor_id === identity.actor_id &&
      marker.request_fingerprint === identity.request_fingerprint &&
      marker.state_commit_id === latest.state_commit_id ? 'committed' : 'blocked';
  }
  if (latest.status === 'ABORTED') return 'aborted';

  const marker = readState().find((item) => item.transaction_id === identity.transaction_id);
  if (!marker) {
    await journal.append({ ...identity, status: 'ABORTED' });
    return 'aborted';
  }
  if (marker.actor_id !== identity.actor_id || marker.request_fingerprint !== identity.request_fingerprint ||
      !marker.state_commit_id) return 'blocked';

  await journal.append({
    ...identity,
    status: 'COMMITTED',
    state_commit_id: marker.state_commit_id,
  });
  return 'committed';
}

test('RR-001: crash after PREPARED with no state marker recovers as ABORTED, never acknowledged', async () => {
  const f = fixture();
  try {
    await f.journal.append({ ...identity, status: 'PREPARED' });
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    assert.equal(await recover(restarted, f.readState), 'aborted');
    assert.equal((await restarted.lookup(identity.transaction_id)).latest?.status, 'ABORTED');
    assert.equal(await recover(restarted, f.readState), 'aborted');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RR-002: crash after durable state marker but before COMMITTED is completed on restart', async () => {
  const f = fixture();
  try {
    await f.journal.append({ ...identity, status: 'PREPARED' });
    f.writeState([{ ...identity, state_commit_id: 'state-commit-42' }]);
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    assert.equal(await recover(restarted, f.readState), 'committed');
    const result = await restarted.lookup(identity.transaction_id);
    assert.equal(result.records.length, 2);
    assert.equal(result.latest?.status, 'COMMITTED');
    assert.equal(result.latest?.state_commit_id, 'state-commit-42');
    assert.equal(await recover(restarted, f.readState), 'committed');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RR-003: COMMITTED without its matching durable state marker fails closed', async () => {
  const f = fixture();
  try {
    await f.journal.append({ ...identity, status: 'PREPARED' });
    await f.journal.append({
      ...identity,
      status: 'COMMITTED',
      state_commit_id: 'state-commit-43',
    });
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    assert.equal(await recover(restarted, f.readState), 'blocked');
    assert.equal((await restarted.lookup(identity.transaction_id)).latest?.status, 'COMMITTED');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RR-004: state marker with a different actor or fingerprint cannot complete PREPARED', async () => {
  const f = fixture();
  try {
    await f.journal.append({ ...identity, status: 'PREPARED' });
    f.writeState([{
      ...identity,
      actor_id: 'different-actor',
      state_commit_id: 'state-commit-44',
    }]);
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    assert.equal(await recover(restarted, f.readState), 'blocked');
    assert.equal((await restarted.lookup(identity.transaction_id)).latest?.status, 'PREPARED');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RR-005: corrupted journal prevents recovery rather than trusting the state marker', async () => {
  const f = fixture();
  try {
    await f.journal.append({ ...identity, status: 'PREPARED' });
    f.writeState([{ ...identity, state_commit_id: 'state-commit-45' }]);
    fs.appendFileSync(f.journalPath, '{"torn":true}');
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    await assert.rejects(recover(restarted, f.readState), JournalCorruptionError);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RR-006: a separate Node process exits after PREPARED and a fresh process context recovers safely', async () => {
  const f = fixture();
  try {
    const script = `
      import { IsolatedReceiptJournal } from './server/isolatedReceiptJournalPrototype.ts';
      const journal = new IsolatedReceiptJournal(process.argv[1]);
      await journal.append({
        transaction_id: 'recovery-tx',
        actor_id: 'synthetic-owner',
        request_fingerprint: '${fingerprint}',
        status: 'PREPARED'
      });
      process.exit(73);
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, f.journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.equal(child.status, 73, child.stderr || child.stdout);
    const restarted = new IsolatedReceiptJournal(f.journalPath);
    assert.equal(await recover(restarted, f.readState), 'aborted');
    assert.equal((await restarted.lookup(identity.transaction_id)).latest?.status, 'ABORTED');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
