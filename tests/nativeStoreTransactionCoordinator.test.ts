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


test('coordinator v2 publishes and removes pinned files and empty directories in one journal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-v2-'));
  fs.writeFileSync(path.join(root, 'old-file.json'), 'old-file');
  fs.mkdirSync(path.join(root, 'old-empty-directory'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'state.json'), 'old-state');
  const directory = addon.openTrusted(root);
  try {
    const entries = directory.listEntries();
    const oldFile = entries.find(entry => entry.name === 'old-file.json');
    const oldDirectory = entries.find(entry => entry.name === 'old-empty-directory');
    assert.ok(oldFile && oldDirectory);
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    coordinator.commitWithRemovals(
      [{ name: 'state.json', bytes: Buffer.from('new-state') }],
      [
        { name: 'old-file.json', expected: oldFile },
        { name: 'old-empty-directory', expected: oldDirectory },
      ],
    );
    assert.equal(fs.readFileSync(path.join(root, 'state.json'), 'utf8'), 'new-state');
    assert.equal(fs.existsSync(path.join(root, 'old-file.json')), false);
    assert.equal(fs.existsSync(path.join(root, 'old-empty-directory')), false);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), false);
    assert.equal(fs.readdirSync(root).filter(name => name.startsWith('.re-store-v2-receipt-')).length, 2);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('coordinator v2 fresh recovery completes a pinned removal after tombstone rename', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-v2-crash-'));
  fs.writeFileSync(path.join(root, 'remove-me.json'), 'remove-me');
  const firstDirectory = addon.openTrusted(root);
  try {
    const expected = firstDirectory.listEntries().find(entry => entry.name === 'remove-me.json');
    assert.ok(expected);
    const coordinator = new NativeStoreTransactionCoordinator(firstDirectory, phase => {
      if (phase === 'after_remove_tombstone_moved') throw new Error('simulated process termination after pinned rename');
    });
    assert.throws(() => coordinator.commitWithRemovals([], [{ name: 'remove-me.json', expected }]),
      /simulated process termination/);
  } finally {
    firstDirectory.close();
  }
  const recoveryDirectory = addon.openTrusted(root);
  try {
    new NativeStoreTransactionCoordinator(recoveryDirectory).recover();
    assert.equal(fs.existsSync(path.join(root, 'remove-me.json')), false);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), false);
    assert.equal(fs.readdirSync(root).filter(name => name.startsWith('.re-store-v2-receipt-')).length, 1);
  } finally {
    recoveryDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('coordinator v2 preserves non-empty directory tombstones and retries only after contents are independently removed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-v2-nonempty-'));
  fs.mkdirSync(path.join(root, 'non-empty'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'non-empty', 'preserve.txt'), 'do-not-delete');
  const firstDirectory = addon.openTrusted(root);
  let tombstone = '';
  try {
    const expected = firstDirectory.listEntries().find(entry => entry.name === 'non-empty');
    assert.ok(expected);
    const coordinator = new NativeStoreTransactionCoordinator(firstDirectory);
    assert.throws(() => coordinator.commitWithRemovals([], [{ name: 'non-empty', expected }]), /non-empty directories are preserved/);
    tombstone = fs.readdirSync(root).find(name => name.startsWith('.re-tombstone-v2-')) ?? '';
    assert.ok(tombstone);
    assert.equal(fs.readFileSync(path.join(root, tombstone, 'preserve.txt'), 'utf8'), 'do-not-delete');
  } finally {
    firstDirectory.close();
  }
  const retryDirectory = addon.openTrusted(root);
  try {
    assert.throws(() => new NativeStoreTransactionCoordinator(retryDirectory).recover(), /non-empty directories are preserved/);
    assert.equal(fs.readFileSync(path.join(root, tombstone, 'preserve.txt'), 'utf8'), 'do-not-delete');
  } finally {
    retryDirectory.close();
  }
  fs.unlinkSync(path.join(root, tombstone, 'preserve.txt'));
  const finalDirectory = addon.openTrusted(root);
  try {
    new NativeStoreTransactionCoordinator(finalDirectory).recover();
    assert.equal(fs.existsSync(path.join(root, tombstone)), false);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), false);
  } finally {
    finalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('coordinator v2 preserves ambiguous directory unlink-before-fsync as uncertain', () => {
  const productionAddon = process.env.RE_NATIVE_DIRFD_ADDON ?? path.resolve('build/native/native_dirfd_capability.node');
  const testAddon = process.env.RE_NATIVE_DIRFD_TEST_ADDON ?? path.resolve('build/native/native_dirfd_capability_test.node');
  assert.ok(fs.existsSync(productionAddon), 'native build must produce the production addon');
  assert.ok(fs.existsSync(testAddon), 'native build must produce the isolated C failpoint addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-v2-rmdir-crash-'));
  fs.mkdirSync(path.join(root, 'target-directory'), { mode: 0o700 });
  const childProgram = `
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = addon.openTrusted(process.env.RE_TEST_ROOT);
    const expected = directory.listEntries().find(entry => entry.name === 'target-directory');
    if (!expected) process.exit(72);
    new NativeStoreTransactionCoordinator(directory).commitWithRemovals([], [
      { name: 'target-directory', expected },
    ]);
    directory.close();
  `;
  const crashed = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', childProgram],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        RE_TEST_ROOT: root,
        RE_NATIVE_DIRFD_ADDON: testAddon,
        RE_NATIVE_FAILPOINT: 'directory_tombstone_after_rmdir_before_parent_fsync',
      },
    },
  );
  assert.equal(crashed.status, 86, `native rmdir failpoint must terminate before parent fsync: ${crashed.stderr}`);
  assert.equal(fs.existsSync(path.join(root, 'target-directory')), false);
  assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-v2-')), false);
  assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), true);
  const recoveryDirectory = addon.openTrusted(root);
  try {
    assert.throws(
      () => new NativeStoreTransactionCoordinator(recoveryDirectory).recover(),
      /both absent without a durable receipt/,
      'the coordinator must not invent success when rmdir may not have reached stable storage',
    );
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), true);
  } finally {
    recoveryDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('coordinator v2 recovers a durable staged deletion receipt after restart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-v2-receipt-stage-'));
  fs.writeFileSync(path.join(root, 'remove-me.json'), 'remove-me');
  const firstDirectory = addon.openTrusted(root);
  try {
    const expected = firstDirectory.listEntries().find(entry => entry.name === 'remove-me.json');
    assert.ok(expected);
    const coordinator = new NativeStoreTransactionCoordinator(firstDirectory, phase => {
      if (phase === 'after_remove_receipt_staged') throw new Error('simulated crash after receipt stage fsync');
    });
    assert.throws(() => coordinator.commitWithRemovals([], [{ name: 'remove-me.json', expected }]),
      /simulated crash after receipt stage fsync/);
    assert.equal(fs.existsSync(path.join(root, 'remove-me.json')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-store-v2-stage-') && name.includes('-receipt-')), true);
  } finally {
    firstDirectory.close();
  }
  const recoveryDirectory = addon.openTrusted(root);
  try {
    new NativeStoreTransactionCoordinator(recoveryDirectory).recover();
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), false);
    assert.equal(fs.readdirSync(root).filter(name => name.startsWith('.re-store-v2-receipt-')).length, 1);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-store-v2-stage-')), false);
  } finally {
    recoveryDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('coordinators reserve native deletion intent, receipt, stage and tombstone namespaces', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-reserved-native-names-'));
  fs.writeFileSync(path.join(root, '.re-tombstone-user-owned'), 'preserve');
  fs.writeFileSync(path.join(root, '.re-delete-intent-user-owned'), 'preserve-intent');
  const directory = addon.openTrusted(root);
  try {
    const entries = directory.listEntries();
    const tombstone = entries.find(entry => entry.name === '.re-tombstone-user-owned');
    assert.ok(tombstone);
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    assert.throws(
      () => coordinator.commitWithRemovals([], [{ name: '.re-tombstone-user-owned', expected: tombstone }]),
      /removal entry is invalid/,
    );
    assert.throws(
      () => coordinator.commit([{ name: '.re-delete-intent-user-owned', bytes: Buffer.from('replace') }]),
      /transaction entry is invalid/,
    );
    assert.equal(fs.readFileSync(path.join(root, '.re-tombstone-user-owned'), 'utf8'), 'preserve');
    assert.equal(fs.readFileSync(path.join(root, '.re-delete-intent-user-owned'), 'utf8'), 'preserve-intent');
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction-v2.json')), false);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
