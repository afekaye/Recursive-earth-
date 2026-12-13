'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { appendOutcomeV2, readOutcomeLedgerV2 } = require('../helpers/nativeArchiveOutcomeV2.cjs');
const { withNativeWriterLock } = require('../helpers/nativeReceiptArchive.cjs');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const uuid = () => crypto.randomUUID();

async function crashWhileHoldingWriterLock(rootPath) {
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const root = await native.openTrustedAsync(rootPath);
  await withNativeWriterLock(root, async () => process.kill(process.pid, 'SIGKILL'));
}

async function worker(rootPath, outcomeName, consumed, consumedRecords) {
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const root = await native.openTrustedAsync(rootPath);
  let directory;
  try {
    directory = await root.openChildAsync(outcomeName);
    // Every broker process reads the same complete consumed-nonce ledger.
    // Supplying only the current process's record would model a broken,
    // per-process ledger and must fail the cross-ledger reconciliation gate.
    const nonceLedger = { async readLedger() { return { status: 'clean', records: consumedRecords }; } };
    const receipt = await appendOutcomeV2({
      directory, lockRoot: root, nonceLedger, consumed, outcome: 'verified',
      verificationReceiptSha256: hash('verification:' + consumed.authorizationId)
    });
    process.stdout.write(JSON.stringify(receipt) + '\n');
  } finally {
    try { await directory?.closeAsync(); } catch {}
    await root.closeAsync();
  }
}

function spawnWorker(rootPath, outcomeName, consumed, consumedRecords) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, 'worker', rootPath, outcomeName, JSON.stringify(consumed), JSON.stringify(consumedRecords)], {
      env: process.env, stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(JSON.parse(stdout.trim())) :
      reject(new Error('worker_exit_' + code + ': ' + stderr + ' ' + stdout)));
  });
}

async function main() {
  if (process.argv[2] === 'worker') {
    return worker(process.argv[3], process.argv[4], JSON.parse(process.argv[5]), JSON.parse(process.argv[6]));
  }
  if (process.argv[2] === 'crash-lock') return crashWhileHoldingWriterLock(process.argv[3]);
  if (process.platform !== 'linux' || !process.env.NATIVE_DIRFD_ADDON) {
    throw new Error('native_linux_dirfd_addon_required');
  }
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-outcome-lock-'));
  fs.chmodSync(rootPath, 0o700);
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const root = await native.openTrustedAsync(rootPath);
  try { await root.mkdirAsync('outcomes'); await root.syncAsync(); }
  finally { await root.closeAsync(); }

  // Simulate a broker dying while it owns the writer marker. The next
  // independent process must reclaim only after /proc boot ID + start ticks
  // prove the recorded lock owner is no longer that process.
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, 'crash-lock', rootPath], {
      env: process.env, stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = ''; child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => signal === 'SIGKILL' ? resolve() :
      reject(new Error('writer_lock_crash_not_observed: ' + code + ' ' + signal + ' ' + stderr)));
  });
  const consumed = Array.from({ length: 8 }, (_, index) => ({
    authorizationId: uuid(), nonce: uuid(), capabilitySha256: hash('capability:' + index),
    ownerSubject: 'cross-process-test-owner', sessionBindingSha256: hash('session:' + index),
    keyId: 'test-key', archiveId: 'cross-process-test-archive', snapshotId: uuid(),
    expectedGeneration: index, expectedManifestSha256: hash('manifest:' + index)
  }));
  try {
    const settled = await Promise.allSettled(consumed.map(record =>
      spawnWorker(rootPath, 'outcomes', record, consumed)
    ));
    // Wait for every child to exit before cleanup, even when one worker fails.
    const failures = settled.filter(result => result.status === 'rejected');
    if (failures.length) {
      throw new AggregateError(failures.map(result => result.reason), 'cross_process_outcome_workers_failed');
    }
    const results = settled.map(result => result.value);
    assert.equal(results.length, consumed.length);
    assert.equal(results.every(result => result.outcome === 'verified'), true);
    assert.equal(new Set(results.map(result => result.authorizationId)).size, consumed.length);
    assert.deepEqual(results.map(result => result.sequence).sort((a,b)=>a-b), [1,2,3,4,5,6,7,8]);
    const readRoot = await native.openTrustedAsync(rootPath);
    try {
      const rootEntries = await readRoot.listAsync();
      assert.equal(rootEntries.includes('.receipt-writer.lock'), false);
      assert.equal(rootEntries.includes('.receipt-writer.recovery.lock'), false);
      const directory = await readRoot.openChildAsync('outcomes');
      try {
        const ledger = await readOutcomeLedgerV2(directory);
        assert.equal(ledger.status, 'clean');
        assert.equal(ledger.records.length, consumed.length);
        assert.equal(ledger.records.every(record => record.outcome === 'verified'), true);
        assert.deepEqual(ledger.records.map(record => record.sequence), [1,2,3,4,5,6,7,8]);
        assert.equal(ledger.records[0].previousHash, '0'.repeat(64));
        for (let index = 1; index < ledger.records.length; index++) {
          assert.equal(ledger.records[index].previousHash, ledger.records[index - 1].hash);
        }
        assert.deepEqual(new Set(ledger.records.map(record => record.authorizationId)),
          new Set(consumed.map(record => record.authorizationId)));
        assert.equal((await directory.listAsync()).length, consumed.length);
      } finally { await directory.closeAsync(); }
    } finally { await readRoot.closeAsync(); }
  } finally { fs.rmSync(rootPath, { recursive: true, force: true }); }
  process.stdout.write('PASS: abandoned writer lock reclaimed only after process-identity proof; eight independent processes serialize outcome appends with contiguous hash chain, unique authorizations and no staging artifacts.\n');
}
main().catch(error => { process.stderr.write(String(error.stack || error) + '\n'); process.exitCode = 1; });
