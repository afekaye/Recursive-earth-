import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_PRODUCTION_BUNDLE_FILE_BYTES,
  MAX_PRODUCTION_BUNDLE_READ_CHUNK_BYTES,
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

    assert.ok(MAX_PRODUCTION_BUNDLE_READ_CHUNK_BYTES <= 8 * 1024 * 1024);
    assert.ok(MAX_PRODUCTION_BUNDLE_READ_CHUNK_BYTES < 16 * 1024 * 1024);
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

test('production bundle verifier streams artifacts larger than the native single-read ceiling', () => {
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


test('production bundle verifier stays below a low descriptor limit across many distinct directories', { skip: process.platform !== 'linux' }, (t) => {
  const childSource = `
    import assert from 'node:assert/strict';
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import os from 'node:os';
    import path from 'node:path';
    import { verifyProductionBundleIntegrityAt } from './server/productionBundleIntegrity.ts';

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-production-bundle-fd-limit-'));
    try {
      const dist = path.join(root, 'dist');
      fs.mkdirSync(dist);
      const files = {};
      for (let i = 0; i < 96; i++) {
        const name = 'dir-' + i;
        const directory = path.join(dist, name);
        fs.mkdirSync(directory);
        const bytes = Buffer.from('descriptor-bound-' + i);
        fs.writeFileSync(path.join(directory, 'asset.bin'), bytes);
        files[name + '/asset.bin'] = crypto.createHash('sha256').update(bytes).digest('hex');
      }
      fs.writeFileSync(path.join(dist, '.re-build-integrity.json'), JSON.stringify({ generated_at: new Date().toISOString(), files }));
      const result = verifyProductionBundleIntegrityAt(root);
      assert.equal(result.verified, true, result.details);
      assert.equal(result.checkedFiles, 96);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  `;
  const child = spawnSync('bash', ['-c', 'ulimit -n 64 || exit 77; exec "$NODE_BIN" --import tsx --input-type=module -e "$CHILD_SOURCE"'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_BIN: process.execPath, CHILD_SOURCE: childSource },
    encoding: 'utf8',
  });
  if (child.status === 77) { t.skip('unable to set a low file-descriptor limit in this environment'); return; }
  assert.equal(child.status, 0, child.stderr || child.stdout || 'descriptor-limited child process failed');
});
