'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');

async function main() {
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-external-sort-'));
  fs.chmodSync(rootPath, 0o700);
  let archive;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    const refs = [];
    const total = 250001;
    const perSegment = 10000;
    for (let start = 0, index = 0; start < total; start += perSegment, index++) {
      const end = Math.min(total, start + perSegment);
      const rows = [];
      for (let n = start; n < end; n++) {
        const receipt = {
          txId: 'external-sort-' + String(n).padStart(9, '0'),
          actorId: 'owner-1',
          fingerprint: 'fp-' + n,
          endpoint: '/api/offline/sync',
          method: 'POST',
          baseRevision: n,
          committedAt: '2026-12-12T00:00:00.000Z',
          outcome: 'revision-' + (n + 1)
        };
        rows.push(JSON.stringify(receipt) + '\n');
      }
      const bytes = Buffer.from(rows.join(''), 'utf8');
      const file = 'large-' + String(index).padStart(5, '0') + '.ndjson';
      await publishBytes(archive.root, file, bytes, true);
      refs.push({ file, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    const manifest = { version: 3, generation: refs.length, segments: refs, baseSegmentCount: 0 };
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(manifest)), false);
    const verified = await archive.verify();
    assert.equal(verified.generation, refs.length);
    assert.equal(verified.segments.length, refs.length);
    const leftovers = (await archive.root.listAsync()).filter(name => name.startsWith('verify-run-'));
    assert.deepEqual(leftovers, [], 'external-sort run files are removed after successful verification');
    const duplicateA = {
      txId: 'cross-run-duplicate', actorId: 'owner-1', fingerprint: 'same-fingerprint',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 7,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-8'
    };
    const duplicateB = { ...duplicateA, outcome: 'revision-9' };
    const duplicateRefs = [];
    for (const [index, receipt] of [duplicateA, duplicateB].entries()) {
      const bytes = Buffer.from(JSON.stringify(receipt) + '\\n');
      const file = 'duplicate-' + index + '.ndjson';
      await publishBytes(archive.root, file, bytes, true);
      duplicateRefs.push({ file, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 1, segments: duplicateRefs, baseSegmentCount: 0
    })), false);
    await assert.rejects(() => archive.verify(), /duplicate_id/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('verify-run-')), [],
      'duplicate rejection removes its own completed sort runs');

    const conflict = { ...duplicateA, actorId: 'different-owner' };
    const conflictRefs = [];
    for (const [index, receipt] of [duplicateA, conflict].entries()) {
      const bytes = Buffer.from(JSON.stringify(receipt) + '\\n');
      const file = 'conflict-' + index + '.ndjson';
      await publishBytes(archive.root, file, bytes, true);
      conflictRefs.push({ file, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 2, segments: conflictRefs, baseSegmentCount: 0
    })), false);
    await assert.rejects(() => archive.verify(), /duplicate_id_identity_conflict/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('verify-run-')), [],
      'identity-conflict rejection removes its own completed sort runs');

    process.stdout.write('PASS: descriptor-backed external sort verifies 250001 unique receipts above the former in-memory ceiling\n');
  } finally {
    if (archive) await archive.close();
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
