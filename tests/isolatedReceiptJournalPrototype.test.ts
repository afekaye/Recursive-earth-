import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  IsolatedReceiptJournal,
  JournalCorruptionError,
} from '../server/isolatedReceiptJournalPrototype.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-receipt-journal-prototype-'));
  const file = path.join(root, 'journal', 'transactions.log');
  return { root, file, journal: new IsolatedReceiptJournal(file) };
}

const fingerprint = (value: string) =>
  // A deterministic 64-character synthetic fingerprint; no production payload is used.
  value.padEnd(64, '0').slice(0, 64);

test('RP-001: PREPARED then COMMITTED is durable and exactly retrievable after restart', async () => {
  const f = fixture();
  try {
    const prepared = await f.journal.append({
      transaction_id: 'rp-001-tx',
      actor_id: 'synthetic-actor',
      request_fingerprint: fingerprint('a'),
      status: 'PREPARED',
      committed_at: new Date(0).toISOString(),
    });
    const committed = await f.journal.append({
      transaction_id: 'rp-001-tx',
      actor_id: 'synthetic-actor',
      request_fingerprint: fingerprint('a'),
      status: 'COMMITTED',
      state_commit_id: 'synthetic-state-commit-1',
      committed_at: new Date(1).toISOString(),
    });
    assert.equal(prepared.sequence, 1);
    assert.equal(committed.sequence, 2);
    const reopened = new IsolatedReceiptJournal(f.file);
    const found = await reopened.lookup('rp-001-tx');
    assert.equal(found.records.length, 2);
    assert.equal(found.latest?.status, 'COMMITTED');
    assert.equal(found.latest?.record_hash, committed.record_hash);
    assert.equal(found.head_sequence, 2);
    assert.equal((await reopened.verify()).valid, true);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RP-002: exact lookup streams a large archive and returns only the requested transaction records', async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 1200; index += 1) {
      await f.journal.append({
        transaction_id: `rp-002-${index}`,
        actor_id: 'synthetic-actor',
        request_fingerprint: fingerprint(String(index)),
        status: 'PREPARED',
      });
      await f.journal.append({
        transaction_id: `rp-002-${index}`,
        actor_id: 'synthetic-actor',
        request_fingerprint: fingerprint(String(index)),
        status: 'COMMITTED',
        state_commit_id: `state-${index}`,
      });
    }
    const found = await f.journal.lookup('rp-002-777');
    assert.equal(found.records.length, 2);
    assert.equal(found.latest?.status, 'COMMITTED');
    assert.equal(found.latest?.state_commit_id, 'state-777');
    assert.equal(found.head_sequence, 2400);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RP-003: transaction identity cannot be changed or prepared twice', async () => {
  const f = fixture();
  try {
    await f.journal.append({
      transaction_id: 'rp-003-tx',
      actor_id: 'actor-a',
      request_fingerprint: fingerprint('b'),
      status: 'PREPARED',
    });
    await assert.rejects(
      f.journal.append({
        transaction_id: 'rp-003-tx',
        actor_id: 'actor-b',
        request_fingerprint: fingerprint('b'),
        status: 'COMMITTED',
        state_commit_id: 'state',
      }),
      /identity or fingerprint changed/
    );
    await assert.rejects(
      f.journal.append({
        transaction_id: 'rp-003-tx',
        actor_id: 'actor-a',
        request_fingerprint: fingerprint('b'),
        status: 'PREPARED',
      }),
      /duplicate preparation/
    );
    assert.equal((await f.journal.lookup('rp-003-tx')).records.length, 1);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RP-004: incomplete final record fails closed instead of being silently ignored', async () => {
  const f = fixture();
  try {
    await f.journal.append({
      transaction_id: 'rp-004-tx',
      actor_id: 'synthetic-actor',
      request_fingerprint: fingerprint('c'),
      status: 'PREPARED',
    });
    fs.appendFileSync(f.file, '{"sequence":2');
    await assert.rejects(f.journal.verify(), JournalCorruptionError);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RP-005: tampering with a complete record is detected by the hash chain', async () => {
  const f = fixture();
  try {
    await f.journal.append({
      transaction_id: 'rp-005-tx',
      actor_id: 'synthetic-actor',
      request_fingerprint: fingerprint('d'),
      status: 'PREPARED',
    });
    const lines = fs.readFileSync(f.file, 'utf8').trimEnd().split('\n');
    const record = JSON.parse(lines[0]);
    record.actor_id = 'tampered-actor';
    lines[0] = JSON.stringify(record);
    fs.writeFileSync(f.file, `${lines.join('\n')}\n`);
    await assert.rejects(f.journal.lookup('rp-005-tx'), /record hash mismatch/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('RP-006: concurrent duplicate preparations serialize and only one may append', async () => {
  const f = fixture();
  try {
    const input = {
      transaction_id: 'rp-006-tx',
      actor_id: 'synthetic-actor',
      request_fingerprint: fingerprint('e'),
      status: 'PREPARED' as const,
    };
    const results = await Promise.allSettled([
      f.journal.append(input),
      f.journal.append(input),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    assert.equal((await f.journal.lookup('rp-006-tx')).records.length, 1);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('RP-007: malformed append input is rejected before it can poison the journal', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      f.journal.append({
        transaction_id: 'rp-007-tx',
        actor_id: 'synthetic-actor',
        request_fingerprint: 'not-a-sha256-digest',
        status: 'PREPARED',
      }),
      /request_fingerprint must be/
    );
    assert.equal(fs.existsSync(f.file), false, 'invalid input must not create a journal file');
    assert.equal((await f.journal.verify()).head_sequence, 0);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
