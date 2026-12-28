import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_PRODUCTION_BUNDLE_FILE_BYTES,
  verifyProductionBundleIntegrityAt,
} from '../server/productionBundleIntegrity.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-production-bundle-integrity-'));
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { mode: 0o755 });
  return { root, dist };
}

function writeManifest(dist: string, files: Record<string, string>) {
  fs.writeFileSync(path.join(dist, '.re-build-integrity.json'), JSON.stringify({
    generated_at: new Date().toISOString(),
    files,
  }));
}

function digest(bytes: Buffer | string) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

test('production bundle verifier accepts nested files through native descriptors', () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.dist, 'assets'));
    const bytes = Buffer.from('verified production asset');
    fs.writeFileSync(path.join(f.dist, 'assets', 'app.js'), bytes);
    writeManifest(f.dist, { 'assets/app.js': digest(bytes) });

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.manifestPresent, true);
    assert.equal(result.verified, true, result.details);
    assert.equal(result.checkedFiles, 1);
    assert.deepEqual(result.mismatchedFiles, []);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('production bundle verifier rejects traversal paths and malformed digests', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'outside.js'), 'outside');
    writeManifest(f.dist, {
      '../outside.js': digest('outside'),
      'assets/app.js': 'not-a-sha256-digest',
    });

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.verified, false);
    assert.equal(result.checkedFiles, 0);
    assert.ok(result.mismatchedFiles.includes('manifest-path-invalid'));
    assert.ok(result.mismatchedFiles.includes('assets/app.js'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('production bundle verifier rejects symlink artifacts without following them', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'outside.js'), 'outside');
    fs.symlinkSync(path.join(f.root, 'outside.js'), path.join(f.dist, 'linked.js'));
    writeManifest(f.dist, { 'linked.js': digest('outside') });

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.verified, false);
    assert.equal(result.checkedFiles, 0);
    assert.deepEqual(result.mismatchedFiles, ['linked.js']);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('production bundle verifier rejects artifacts exceeding the per-file byte cap', () => {
  const f = fixture();
  try {
    const artifact = path.join(f.dist, 'oversized.bin');
    fs.closeSync(fs.openSync(artifact, 'w'));
    fs.truncateSync(artifact, MAX_PRODUCTION_BUNDLE_FILE_BYTES + 1);
    writeManifest(f.dist, { 'oversized.bin': '0'.repeat(64) });

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.verified, false);
    assert.equal(result.checkedFiles, 0);
    assert.deepEqual(result.mismatchedFiles, ['oversized.bin']);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('production bundle verifier rejects an oversized manifest before parsing', () => {
  const f = fixture();
  try {
    const manifest = path.join(f.dist, '.re-build-integrity.json');
    fs.closeSync(fs.openSync(manifest, 'w'));
    fs.truncateSync(manifest, 2 * 1024 * 1024 + 1);

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.manifestPresent, true);
    assert.equal(result.verified, false);
    assert.deepEqual(result.mismatchedFiles, ['manifest-invalid']);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('production bundle verifier reads artifacts larger than one native read in bounded chunks', () => {
  const f = fixture();
  try {
    const bytes = Buffer.alloc(16 * 1024 * 1024 + 1, 0x5a);
    fs.writeFileSync(path.join(f.dist, 'large-asset.bin'), bytes);
    writeManifest(f.dist, { 'large-asset.bin': digest(bytes) });

    const result = verifyProductionBundleIntegrityAt(f.root);

    assert.equal(result.manifestPresent, true);
    assert.equal(result.verified, true, result.details);
    assert.equal(result.checkedFiles, 1);
    assert.deepEqual(result.mismatchedFiles, []);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
