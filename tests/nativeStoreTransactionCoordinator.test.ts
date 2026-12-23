import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';

const addon = loadNativeReceiptDescriptorAddon();

test('native store coordinator publishes primary and last-good as one recoverable generation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-'));
  const directory = addon.openTrusted(root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    coordinator.recover();
    const bytes = Buffer.from('{"generation":2,"verified":true}');
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes },
      { name: 'recursive-earth-state.json.last-good', bytes },
    ]);
    assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json')), bytes);
    assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good')), bytes);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    const afterFirstCommit = fs.readdirSync(root).sort();
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes },
      { name: 'recursive-earth-state.json.last-good', bytes },
    ]);
    assert.deepEqual(fs.readdirSync(root).sort(), afterFirstCommit,
      'idempotent commits must not leave unreferenced stage artifacts');
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const crashPhase of [
  'after_intent_durable',
  'after_target_published',
  'after_journal_unlinked_before_sync',
]) {
  test(`fresh-process recovery rolls forward after process termination at ${crashPhase}`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-crash-'));
    fs.writeFileSync(path.join(root, 'recursive-earth-state.json'), '{"generation":1}');
    fs.writeFileSync(path.join(root, 'recursive-earth-state.json.last-good'), '{"generation":1}');
    const child = spawnSync(
      'bun',
      ['run', path.join(process.cwd(), 'tests/fixtures/nativeStoreTransactionCrashChild.ts')],
      {
        encoding: 'utf8',
        env: { ...process.env, RE_STORE_TRANSACTION_CRASH_ROOT: root, RE_STORE_TRANSACTION_CRASH_PHASE: crashPhase },
      },
    );
    assert.equal(child.status, 86, `child must terminate at the injected crash boundary: ${child.stderr}`);

    const directory = addon.openTrusted(root);
    try {
      new NativeStoreTransactionCoordinator(directory).recover();
      const primary = fs.readFileSync(path.join(root, 'recursive-earth-state.json'));
      const lastGood = fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good'));
      assert.deepEqual(primary, Buffer.from('{"generation":2,"verified":true}'));
      assert.deepEqual(lastGood, primary);
      assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    } finally {
      directory.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
