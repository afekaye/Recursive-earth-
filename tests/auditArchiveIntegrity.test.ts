import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveOverflowAuditEntries,
  readArchivedAuditEntries,
  sha256Hex,
} from '../server/backupManager.ts';
import type { AuditLogEntry } from '../src/types/recursiveEarth.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-archive-integrity-'));
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function entry(id: string): AuditLogEntry {
  return {
    id,
    actor_id: 'owner-test',
    actor_email: 'owner@example.test',
    event_type: 'AUDIT_ARCHIVE_TEST',
    severity: 'info',
    resource_type: 'test',
    resource_id: id,
    outcome: 'recorded',
    details: `Audit archive fixture ${id}`,
    created_at: new Date(Date.UTC(2026, 11, 10, 12, 0, 0)).toISOString(),
  };
}

test('audit archive deduplication scans older chunks beyond the former 25-chunk horizon', () => {
  const box = fixture();
  try {
    const first = entry('oldest-entry-id');
    const initial = archiveOverflowAuditEntries(box.root, [first]);
    assert.equal(initial.ok, true);
    for (let index = 1; index < 26; index++) {
      const result = archiveOverflowAuditEntries(box.root, [entry(`entry-${index}`)]);
      assert.equal(result.ok, true);
    }
    const duplicate = archiveOverflowAuditEntries(box.root, [first]);
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.newArchivedCount, 0);
    assert.equal(duplicate.totalArchivedCount, 26);
    const archived = readArchivedAuditEntries(box.root, 100);
    assert.equal(archived.errors.length, 0);
    assert.equal(archived.entries.filter((item) => item.id === first.id).length, 1);
  } finally {
    box.cleanup();
  }
});

test('audit archive refuses to append when an existing chunk payload disagrees with verified metadata', () => {
  const box = fixture();
  try {
    const created = archiveOverflowAuditEntries(box.root, [entry('first-entry')]);
    assert.equal(created.ok, true);
    const indexPath = path.join(box.root, 'audit-index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    const meta = index.chunks[0];
    const chunkPath = path.join(box.root, meta.filename);
    const chunk = JSON.parse(fs.readFileSync(chunkPath, 'utf8'));
    chunk.entry_count = 2;
    const chunkJson = JSON.stringify(chunk, null, 2);
    fs.writeFileSync(chunkPath, chunkJson);
    meta.sha256 = sha256Hex(chunkJson);
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    const append = archiveOverflowAuditEntries(box.root, [entry('second-entry')]);
    assert.equal(append.ok, false);
    assert.match(append.error || '', /payload identity or count validation/);
    const read = readArchivedAuditEntries(box.root, 100);
    assert.ok(read.errors.some((message) => /payload identity or count validation/.test(message)));
  } finally {
    box.cleanup();
  }
});

test('audit archive writer fails closed while another process holds the index lock', () => {
  const box = fixture();
  try {
    const lockPath = path.join(box.root, '.audit-index.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, started_at: new Date().toISOString() }));
    const blocked = archiveOverflowAuditEntries(box.root, [entry('lock-blocked-entry')]);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error || '', /writer holds the index lock/);
    assert.equal(fs.existsSync(path.join(box.root, 'audit-index.json')), false);
    assert.equal(fs.existsSync(lockPath), true);

    fs.unlinkSync(lockPath);
    const retried = archiveOverflowAuditEntries(box.root, [entry('lock-blocked-entry')]);
    assert.equal(retried.ok, true);
    assert.equal(retried.newArchivedCount, 1);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    box.cleanup();
  }
});

test('audit archive index rejects duplicate chunk references and inconsistent aggregate counts', () => {
  const box = fixture();
  try {
    const created = archiveOverflowAuditEntries(box.root, [entry('index-entry')]);
    assert.equal(created.ok, true);
    const indexPath = path.join(box.root, 'audit-index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    index.total_archived_entries = 7;
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    const append = archiveOverflowAuditEntries(box.root, [entry('second-entry')]);
    assert.equal(append.ok, false);
    assert.match(append.error || '', /total does not match/);
  } finally {
    box.cleanup();
  }
});
