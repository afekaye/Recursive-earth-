import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveDisplacedCheckpointRecords,
  listDisplacedCheckpointArchiveInventory,
  readDisplacedCheckpointArchive,
} from '../server/backupManager.ts';
import type { CheckpointConflictReport } from '../src/types/recursiveEarth.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-displaced-archive-'));
  const displacedDir = path.join(root, 'displaced-checkpoints');
  return {
    root,
    displacedDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function createArchive(displacedDir: string) {
  return archiveDisplacedCheckpointRecords(displacedDir, {
    checkpointId: 'checkpoint-fixture-1',
    ecosystemFace: 'positive',
    actorEmail: 'owner@example.test',
    displacedDescendants: [],
    preservedUcreRecords: [],
    preservedCreationOverrides: {},
    preservedRecoinWallets: [],
    conflictReport: {} as CheckpointConflictReport,
  });
}

test('displaced checkpoint archive can be read only after manifest and payload verification', () => {
  const box = fixture();
  try {
    const created = createArchive(box.displacedDir);
    assert.equal(created.ok, true);
    assert.ok(created.meta);
    const restored = readDisplacedCheckpointArchive(box.displacedDir, created.meta!.id);
    assert.equal(restored.ok, true);
    assert.equal(restored.meta?.archive_sha256, created.meta!.archive_sha256);
    assert.equal(restored.payload?.checkpoint_id, 'checkpoint-fixture-1');
    assert.deepEqual(restored.payload?.displaced_descendants, []);
    assert.deepEqual(restored.payload?.preserved_ucre_records, []);
    assert.deepEqual(restored.payload?.preserved_recoin_wallets, []);
  } finally {
    box.cleanup();
  }
});

test('displaced checkpoint archive rejects archive-byte tampering', () => {
  const box = fixture();
  try {
    const created = createArchive(box.displacedDir);
    assert.ok(created.meta);
    const archivePath = path.join(box.displacedDir, created.meta!.archive_filename);
    const bytes = fs.readFileSync(archivePath);
    bytes[bytes.length - 1] = bytes[bytes.length - 1] ^ 0xff;
    fs.writeFileSync(archivePath, bytes);
    const result = readDisplacedCheckpointArchive(box.displacedDir, created.meta!.id);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /SHA-256 verification failed/);
  } finally {
    box.cleanup();
  }
});

test('displaced checkpoint archive rejects manifest count mismatch', () => {
  const box = fixture();
  try {
    const created = createArchive(box.displacedDir);
    assert.ok(created.meta);
    const manifestPath = path.join(box.displacedDir, created.meta!.manifest_filename);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.preserved_wallet_count = 1;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = readDisplacedCheckpointArchive(box.displacedDir, created.meta!.id);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /counts do not match/);
  } finally {
    box.cleanup();
  }
});

test('displaced checkpoint archive inventory verifies complete pairs and reports orphan files without deleting them', () => {
  const box = fixture();
  try {
    const created = createArchive(box.displacedDir);
    assert.ok(created.meta);
    const valid = listDisplacedCheckpointArchiveInventory(box.displacedDir);
    assert.equal(valid.complete, true);
    assert.equal(valid.items.find((item) => item.id === created.meta!.id)?.status, 'verified');

    const manifestPath = path.join(box.displacedDir, created.meta!.manifest_filename);
    fs.unlinkSync(manifestPath);
    const orphanArchive = listDisplacedCheckpointArchiveInventory(box.displacedDir);
    assert.equal(orphanArchive.items.find((item) => item.id === created.meta!.id)?.status, 'orphan_archive');
    assert.equal(fs.existsSync(path.join(box.displacedDir, created.meta!.archive_filename)), true);

    fs.unlinkSync(path.join(box.displacedDir, created.meta!.archive_filename));
    fs.writeFileSync(manifestPath, JSON.stringify(created.meta));
    const orphanManifest = listDisplacedCheckpointArchiveInventory(box.displacedDir);
    assert.equal(orphanManifest.items.find((item) => item.id === created.meta!.id)?.status, 'orphan_manifest');
    assert.equal(fs.existsSync(manifestPath), true);
  } finally {
    box.cleanup();
  }
});

test('displaced checkpoint archive inventory reports invalid pairs and explicit truncation', () => {
  const box = fixture();
  try {
    const first = createArchive(box.displacedDir);
    const second = createArchive(box.displacedDir);
    assert.ok(first.meta && second.meta);
    const archivePath = path.join(box.displacedDir, first.meta!.archive_filename);
    const bytes = fs.readFileSync(archivePath);
    bytes[0] = bytes[0] ^ 0xff;
    fs.writeFileSync(archivePath, bytes);
    const completeInventory = listDisplacedCheckpointArchiveInventory(box.displacedDir, 2);
    assert.equal(completeInventory.complete, true);
    assert.ok(completeInventory.items.some((item) => item.status === 'invalid'));
    const truncated = listDisplacedCheckpointArchiveInventory(box.displacedDir, 1);
    assert.equal(truncated.complete, false);
    assert.match(truncated.error || '', /capped at 1/);
    assert.equal(truncated.items.length, 1);
  } finally {
    box.cleanup();
  }
});

test('displaced checkpoint archive reader rejects traversal identifiers and symlink manifests', () => {
  const box = fixture();
  try {
    assert.equal(readDisplacedCheckpointArchive(box.displacedDir, '../outside').ok, false);
    const created = createArchive(box.displacedDir);
    assert.ok(created.meta);
    const manifestPath = path.join(box.displacedDir, created.meta!.manifest_filename);
    const externalManifest = path.join(box.root, 'external.manifest.json');
    fs.renameSync(manifestPath, externalManifest);
    fs.symlinkSync(externalManifest, manifestPath);
    const result = readDisplacedCheckpointArchive(box.displacedDir, created.meta!.id);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /non-symlink/);
  } finally {
    box.cleanup();
  }
});
