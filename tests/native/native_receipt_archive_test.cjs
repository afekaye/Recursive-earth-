'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');

async function main() {
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-receipt-'));
  fs.chmodSync(rootPath, 0o700);
  let archive;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    const initial = Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] }));
    await publishBytes(archive.root, 'manifest.json', initial, true);
    const receipt = {
      txId: 'native-tx-1', actorId: 'owner-1', fingerprint: 'fp-native',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 7,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-8'
    };
    assert.equal(await archive.append(receipt), 'committed');
    assert.equal(await archive.append(receipt), 'replayed');
    assert.deepEqual(await archive.lookup(receipt.txId), receipt);
    const verified = await archive.verify();
    assert.equal(verified.generation, 1);
    assert.equal(verified.segments.length, 1);
    assert.equal(verified.baseSegmentCount, 0);

    // A changed outcome alone is an idempotent replay under the archive identity contract.
    // Change a fingerprint field to exercise a true transaction-identity conflict.
    const changed = { ...receipt, fingerprint: 'different-fingerprint' };
    await assert.rejects(() => archive.append(changed), /conflict_review/);

    const second = { ...receipt, txId: 'native-tx-2', baseRevision: 8, outcome: 'revision-9' };
    assert.equal(await archive.append(second), 'committed');
    const finalManifest = await archive.verify();
    assert.equal(finalManifest.generation, 2);
    assert.equal(finalManifest.segments.length, 2);
    assert.equal((await archive.lookup(second.txId)).outcome, 'revision-9');

    // A separate native capability contends on the same descriptor-relative writer lock.
    const secondHandle = await NativeReceiptArchive.open(native, rootPath);
    const third = { ...receipt, txId: 'native-tx-3', baseRevision: 9, outcome: 'revision-10' };
    const fourth = { ...receipt, txId: 'native-tx-4', baseRevision: 10, outcome: 'revision-11' };
    const results = await Promise.all([archive.append(third), secondHandle.append(fourth)]);
    assert.deepEqual(results.sort(), ['committed', 'committed']);
    assert.equal((await archive.verify()).segments.length, 4);
    await secondHandle.close();

    // Re-open from a fresh trusted root capability and verify persisted bytes.
    await archive.close();
    archive = await NativeReceiptArchive.open(native, rootPath);
    assert.equal((await archive.verify()).generation, 4);

    // Digest verification must reject a modified referenced segment.
    const manifest = await archive.loadManifest();
    const segment = manifest.segments[0].file;
    const target = path.join(rootPath, segment);
    const bytes = fs.readFileSync(target);
    fs.writeFileSync(target, Buffer.concat([bytes, Buffer.from('tamper')]));
    await assert.rejects(() => archive.verify(), /segment_digest_mismatch/);
  } finally {
    if (archive) { try { await archive.close(); } catch {} }
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
  process.stdout.write('PASS: native descriptor archive append/verify/replay/conflict, cross-capability writer lock and digest rejection\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
