import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveOverflowAuditEntries,
  readArchivedAuditEntries,
  sha256Hex,
  MAX_BACKUP_PLAINTEXT_BYTES,
} from '../server/backupManager.ts';
import type { AuditLogEntry } from '../src/types/recursiveEarth.ts';

function sampleEntry(id = 'audit-entry-1'): AuditLogEntry {
  return {
    id,
    actor_id: 'owner-1',
    actor_email: 'owner@example.invalid',
    event_type: 'TEST_EVENT',
    severity: 'info',
    resource_type: 'test',
    resource_id: null,
    outcome: 'recorded',
    details: 'archive schema validation fixture',
    created_at: '2026-12-23T00:00:00.000Z',
  };
}

function createArchive() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-schema-'));
  const archived = archiveOverflowAuditEntries(root, [sampleEntry()]);
  assert.equal(archived.ok, true, archived.error);
  const indexPath = path.join(root, 'audit-index.json');
  const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  assert.equal(index.chunks.length, 1);
  const chunkPath = path.join(root, index.chunks[0].filename);
  return { root, indexPath, index, chunkPath };
}

function rewriteChunkAndIndex(
  fixture: ReturnType<typeof createArchive>,
  mutate: (payload: Record<string, unknown>) => void,
) {
  const payload = JSON.parse(fs.readFileSync(fixture.chunkPath, 'utf8')) as Record<string, unknown>;
  mutate(payload);
  const bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  fs.writeFileSync(fixture.chunkPath, bytes);
  fixture.index.chunks[0].sha256 = sha256Hex(bytes);
  fs.writeFileSync(fixture.indexPath, JSON.stringify(fixture.index, null, 2));
}

function snapshotDirectory(root: string): string {
  return fs.readdirSync(root).sort().map(name =>
    name + '\0' + fs.readFileSync(path.join(root, name)).toString('base64')
  ).join('\n');
}

test('audit archive v1 schema accepts a generated legacy-format archive', () => {
  const fixture = createArchive();
  try {
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.entries, [sampleEntry()]);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive index rejects duplicate chunk identities without changing archive bytes', () => {
  const fixture = createArchive();
  try {
    fixture.index.chunks.push({ ...fixture.index.chunks[0] });
    fixture.index.total_archived_entries = 2;
    fs.writeFileSync(fixture.indexPath, JSON.stringify(fixture.index, null, 2));
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('duplicate chunk')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive chunk rejects mismatched payload counts even when its digest matches', () => {
  const fixture = createArchive();
  try {
    rewriteChunkAndIndex(fixture, payload => { payload.entry_count = 2; });
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('does not match its index entry')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive chunk rejects malformed entry shapes even when its digest matches', () => {
  const fixture = createArchive();
  try {
    rewriteChunkAndIndex(fixture, payload => {
      const entries = payload.entries as Array<Record<string, unknown>>;
      entries[0].severity = 'untrusted-severity';
    });
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('failed structural validation')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive chunk rejects a mismatched chunk identifier even when its digest matches', () => {
  const fixture = createArchive();
  try {
    rewriteChunkAndIndex(fixture, payload => { payload.chunk_id = 'audit_chunk_substituted'; });
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('does not match its index entry')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive index rejects an aggregate count that differs from chunk totals', () => {
  const fixture = createArchive();
  try {
    fixture.index.total_archived_entries = 2;
    fs.writeFileSync(fixture.indexPath, JSON.stringify(fixture.index, null, 2));
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('aggregate entry count')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive index rejects a filename that is not derived from its chunk identifier', () => {
  const fixture = createArchive();
  try {
    fixture.index.chunks[0].filename = 'audit_chunk_other.json';
    fs.writeFileSync(fixture.indexPath, JSON.stringify(fixture.index, null, 2));
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('metadata 0 failed')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('audit archive chunk rejects duplicate entry identifiers even when its digest matches', () => {
  const fixture = createArchive();
  try {
    rewriteChunkAndIndex(fixture, payload => {
      const entries = payload.entries as Array<Record<string, unknown>>;
      entries.push({ ...entries[0] });
      payload.entry_count = 2;
    });
    fixture.index.chunks[0].entry_count = 2;
    fixture.index.total_archived_entries = 2;
    fs.writeFileSync(fixture.indexPath, JSON.stringify(fixture.index, null, 2));
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('duplicate entry identifiers')));
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('pathname compatibility reader rejects symlinked archive chunks', () => {
  const fixture = createArchive();
  try {
    const realPath = fixture.chunkPath + '.real';
    fs.renameSync(fixture.chunkPath, realPath);
    fs.symlinkSync(realPath, fixture.chunkPath);
    const before = snapshotDirectory(fixture.root);
    const result = readArchivedAuditEntries(fixture.root);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.length > 0);
    assert.equal(snapshotDirectory(fixture.root), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('pathname compatibility reader rejects oversized archive chunks before reading bytes', () => {
  const fixture = createArchive();
  try {
    fs.truncateSync(fixture.chunkPath, MAX_BACKUP_PLAINTEXT_BYTES + 1);
    const before = fs.statSync(fixture.chunkPath);
    const result = readArchivedAuditEntries(fixture.root);
    const after = fs.statSync(fixture.chunkPath);
    assert.deepEqual(result.entries, []);
    assert.ok(result.errors.some(error => error.includes('bounded read limit')));
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
