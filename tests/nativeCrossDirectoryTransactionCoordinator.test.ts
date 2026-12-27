import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NativeCrossDirectoryTransactionCoordinator } from '../server/nativeCrossDirectoryTransactionCoordinator.ts';
import { requireNativeMountIdentityV4 } from '../server/receiptArchive/nativeCapability.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptStoreDirectory,
} from '../server/receiptArchive/nativeAddonLoader.ts';

const addonPath = process.env.RE_NATIVE_DIRFD_ADDON;

const childProgram = `
  import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
  import { NativeCrossDirectoryTransactionCoordinator } from './server/nativeCrossDirectoryTransactionCoordinator.ts';
  const addon = loadNativeReceiptDescriptorAddon();
  const root = openNativeReceiptStoreDirectory(addon, process.env.RE_CROSS_ROOT);
  try {
    const primary = root.openChild('primary');
    const staging = root.openChild('staging');
    const expected = primary.listEntries().find(entry => entry.name === 'state.json') ?? null;
    const mode = process.env.RE_CROSS_MODE;
    const coordinator = new NativeCrossDirectoryTransactionCoordinator(root, phase => {
      if (process.env.RE_CROSS_CRASH_AT === phase) process.exit(86);
    }, process.env.RE_MOUNT_IDENTITY_EPOCH ?? '');
    if (mode === 'commit' || mode === 'commit-twice') {
      coordinator.commit([
        { stageParticipant: 'staging', targetParticipant: 'primary', targetName: 'state.json',
          bytes: Buffer.from('new-state-generation'), expectedPredecessor: expected },
        { stageParticipant: 'staging', targetParticipant: 'backup', targetName: 'manifest.json',
          bytes: Buffer.from('new-manifest-generation'), expectedPredecessor: null },
      ]);
      if (mode === 'commit-twice') {
        const nextExpected = primary.listEntries().find(entry => entry.name === 'state.json') ?? null;
        coordinator.commit([{
          stageParticipant: 'staging', targetParticipant: 'primary', targetName: 'state.json',
          bytes: Buffer.from('third-state-generation'), expectedPredecessor: nextExpected,
        }]);
      }
    } else if (mode === 'read') {
      const value = coordinator.withConsistentRead(() => {
        const participant = root.openChild('primary');
        try {
          const file = participant.openRead('state.json');
          try { return file.read(1024).toString('utf8'); }
          finally { file.close(); }
        } finally { participant.close(); }
      });
      process.stdout.write(value);
    } else {
      try { coordinator.recover(); }
      catch (error) {
        process.stderr.write(String(error?.code ?? error) + '\\n');
        process.exitCode = 23;
      }
    }
    primary.close();
    staging.close();
  } finally {
    root.close();
  }
`;

function rootPath(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-cross-dir-transaction-'));
  fs.chmodSync(root, 0o700);
  return root;
}

function fixture(): string {
  assert.ok(addonPath, 'native-dirfd workflow must provide RE_NATIVE_DIRFD_ADDON');
  const rootPathValue = rootPath();
  const addon = loadNativeReceiptDescriptorAddon();
  const root = openNativeReceiptStoreDirectory(addon, rootPathValue);
  try {
    root.lockExclusive();
    root.assertLocked();
    root.mkdir('primary', 0o700);
    root.mkdir('backup', 0o700);
    root.mkdir('staging', 0o700);
    const primary = root.openChild('primary');
    try {
      primary.lockExclusive();
      primary.assertLocked();
      const file = primary.createExclusive('state.json', 0o600);
      try {
        const written = file.write(Buffer.from('old-state-generation'));
        assert.equal(written, Buffer.byteLength('old-state-generation'));
        file.sync();
      } finally { file.close(); }
      primary.sync();
      primary.unlock();
    } finally { primary.close(); }
    root.sync();
    root.unlock();
  } finally { root.close(); }
  return rootPathValue;
}

const MOUNT_EPOCH = '11111111-1111-4111-8111-111111111111';

function child(root: string, mode: 'commit' | 'commit-twice' | 'recover' | 'read', crashAt?: string,
               mountEpoch = MOUNT_EPOCH) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RE_NATIVE_DIRFD_ADDON: addonPath!,
    RE_CROSS_ROOT: root,
    RE_CROSS_MODE: mode,
    RE_MOUNT_IDENTITY_EPOCH: mountEpoch,
  };
  if (crashAt?.startsWith('native:')) {
    env.RE_NATIVE_FAILPOINT = crashAt.slice('native:'.length);
    delete env.RE_CROSS_CRASH_AT;
  } else {
    delete env.RE_NATIVE_CRASH_AT;
    delete env.RE_NATIVE_FAILPOINT;
    if (crashAt) env.RE_CROSS_CRASH_AT = crashAt;
    else delete env.RE_CROSS_CRASH_AT;
  }
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 30_000, env,
  });
}

function assertRecovered(root: string) {
  assert.equal(fs.readFileSync(path.join(root, 'primary', 'state.json'), 'utf8'), 'new-state-generation');
  assert.equal(fs.readFileSync(path.join(root, 'backup', 'manifest.json'), 'utf8'), 'new-manifest-generation');
  const tombstones = fs.readdirSync(path.join(root, 'primary')).filter(name => name.startsWith('.re-tombstone-cross-dir-'));
  assert.equal(tombstones.length, 1, 'old predecessor must be retained, not deleted');
  assert.equal(fs.readFileSync(path.join(root, 'primary', tombstones[0]), 'utf8'), 'old-state-generation');
}

test('cross-directory transaction publishes multiple participants and retains replaced predecessor', { skip: !addonPath }, () => {
  const root = fixture();
  try {
    const result = child(root, 'commit');
    assert.equal(result.status, 0, result.stderr);
    const recovered = child(root, 'recover');
    assert.equal(recovered.status, 0, recovered.stderr);
    const gatedRead = child(root, 'read');
    assert.equal(gatedRead.status, 0, gatedRead.stderr);
    assert.equal(gatedRead.stdout, 'new-state-generation');
    assertRecovered(root);
    const receiptName = fs.readdirSync(root).find(name => name.startsWith('.re-cross-dir-receipt-'));
    assert.ok(receiptName, 'completion receipt is durable');
    const receipt = JSON.parse(fs.readFileSync(path.join(root, receiptName), 'utf8')) as {
      format_version: number; mount_epoch: string; root_mount_id_unique: string;
      participants: Array<{ identity: { identity_version: number; mnt_id_unique: string } }>;
    };
    assert.equal(receipt.format_version, 2, 'receipt uses mount-bound schema v2');
    assert.equal(receipt.mount_epoch, MOUNT_EPOCH, 'receipt binds the trusted restart epoch');
    assert.match(receipt.root_mount_id_unique, /^(0|[1-9][0-9]*)$/, 'receipt binds the root journal authority mount');
    const rootCapability = loadNativeReceiptDescriptorAddon().openTrusted(root);
    try {
      assert.equal(receipt.root_mount_id_unique, requireNativeMountIdentityV4(rootCapability).mntIdUnique.toString(),
        'receipt root mount identity matches the retained root descriptor');
    } finally { rootCapability.close(); }
    assert.ok(receipt.participants.every(participant => participant.identity.identity_version === 4 &&
      typeof participant.identity.mnt_id_unique === 'string'), 'every participant receipt binds a unique mount ID');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('successive root generations preserve historical receipts while verifying latest targets', { skip: !addonPath }, () => {
  const root = fixture();
  try {
    const result = child(root, 'commit-twice');
    assert.equal(result.status, 0, result.stderr);
    const recovered = child(root, 'recover');
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(fs.readFileSync(path.join(root, 'primary', 'state.json'), 'utf8'), 'third-state-generation');
    assert.equal(fs.readFileSync(path.join(root, 'backup', 'manifest.json'), 'utf8'), 'new-manifest-generation');
    const tombstones = fs.readdirSync(path.join(root, 'primary')).filter(name => name.startsWith('.re-tombstone-cross-dir-'));
    assert.equal(tombstones.length, 2);
    assert.deepEqual(tombstones.map(name => fs.readFileSync(path.join(root, 'primary', name), 'utf8')).sort(),
      ['new-state-generation', 'old-state-generation']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

for (const phase of [
  'after_intent_durable',
  'after_tombstone_move_returned',
  'after_target_published_before_participant_sync',
  'after_receipt_durable_before_journal_unlink',
  'after_journal_unlinked_before_root_sync',
]) {
  test('fresh-process recovery after ' + phase, { skip: !addonPath }, () => {
    const root = fixture();
    try {
      const crashed = child(root, 'commit', phase);
      assert.equal(crashed.status, 86, crashed.stderr);
      const recovery = child(root, 'recover');
      assert.equal(recovery.status, 0, recovery.stderr);
      assertRecovered(root);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}

for (const phase of [
  'file_tombstone_after_rename_before_parent_fsync',
  'file_tombstone_after_parent_fsync',
]) {
  test('native C fresh-process recovery at ' + phase, { skip: !addonPath }, () => {
    const root = fixture();
    try {
      const crashed = child(root, 'commit', 'native:' + phase);
      assert.equal(crashed.status, 86, crashed.stderr);
      const recovery = child(root, 'recover');
      assert.equal(recovery.status, 0, recovery.stderr);
      assertRecovered(root);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}

test('stale expected predecessor is rejected before root intent publication', { skip: !addonPath }, () => {
  const rootPathValue = fixture();
  const addon = loadNativeReceiptDescriptorAddon();
  const root = openNativeReceiptStoreDirectory(addon, rootPathValue);
  const primary = root.openChild('primary');
  const staging = root.openChild('staging');
  try {
    const expected = primary.listEntries().find(item => item.name === 'state.json');
    assert.ok(expected);
    fs.writeFileSync(path.join(rootPathValue, 'primary', 'state.json'), 'changed-before-intent');
    const coordinator = new NativeCrossDirectoryTransactionCoordinator(root, undefined, MOUNT_EPOCH);
    assert.throws(() => coordinator.commit([{
      stageParticipant: 'staging', targetParticipant: 'primary', targetName: 'state.json',
      bytes: Buffer.from('new-state-generation'), expectedPredecessor: expected,
    }]), { code: 'CONFLICT' });
    assert.equal(fs.readFileSync(path.join(rootPathValue, 'primary', 'state.json'), 'utf8'), 'changed-before-intent');
    assert.equal(fs.existsSync(path.join(rootPathValue, '.re-cross-dir-journal.json')), false);
  } finally {
    primary.close();
    staging.close();
    root.close();
    fs.rmSync(rootPathValue, { recursive: true, force: true });
  }
});

test('bind mounts of the same filesystem have distinct unique mount identities when provisioned', {
  skip: !addonPath || !process.env.RE_BIND_MOUNT_IDENTITY_ROOT,
}, () => {
  const root = process.env.RE_BIND_MOUNT_IDENTITY_ROOT!;
  const sourcePath = path.join(root, 'source');
  const bindPath = path.join(root, 'bind');
  const sourceStat = fs.statSync(sourcePath);
  const bindStat = fs.statSync(bindPath);
  assert.equal(sourceStat.dev, bindStat.dev, 'bind pair must resolve to the same filesystem device');
  const addon = loadNativeReceiptDescriptorAddon();
  const source = addon.openTrusted(sourcePath);
  const bind = addon.openTrusted(bindPath);
  try {
    const sourceMount = requireNativeMountIdentityV4(source);
    const bindMount = requireNativeMountIdentityV4(bind);
    assert.equal(sourceMount.identityAbiVersion, 4);
    assert.equal(bindMount.identityAbiVersion, 4);
    assert.equal(sourceMount.mntIdUniqueValid, true);
    assert.equal(bindMount.mntIdUniqueValid, true);
    assert.notEqual(sourceMount.mntIdUnique, bindMount.mntIdUnique,
      'distinct bind mounts must not collapse to the same unique mount identity');
  } finally {
    source.close();
    bind.close();
  }
});

test('a changed boot/mount epoch blocks recovery and preserves the durable journal', { skip: !addonPath }, () => {
  const root = fixture();
  try {
    const crashed = child(root, 'commit', 'after_intent_durable');
    assert.equal(crashed.status, 86, crashed.stderr);
    const changedEpoch = '22222222-2222-4222-8222-222222222222';
    const recovery = child(root, 'recover', undefined, changedEpoch);
    assert.equal(recovery.status, 23, recovery.stderr);
    assert.equal(recovery.stderr.trim(), 'UNCERTAIN', 'epoch mismatch is reported as an uncertain, fail-closed recovery result');
    assert.equal(fs.readFileSync(path.join(root, 'primary', 'state.json'), 'utf8'), 'old-state-generation');
    assert.equal(fs.existsSync(path.join(root, '.re-cross-dir-journal.json')), true,
      'journal remains available for explicit reconciliation');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('foreign target replacement after durable intent fails closed and preserves evidence', { skip: !addonPath }, () => {
  const root = fixture();
  try {
    const crashed = child(root, 'commit', 'after_intent_durable');
    assert.equal(crashed.status, 86, crashed.stderr);
    fs.writeFileSync(path.join(root, 'primary', 'state.json'), 'foreign-writer-bytes');
    const recovery = child(root, 'recover');
    assert.equal(recovery.status, 23, recovery.stderr);
    assert.equal(fs.readFileSync(path.join(root, 'primary', 'state.json'), 'utf8'), 'foreign-writer-bytes');
    assert.equal(fs.existsSync(path.join(root, '.re-cross-dir-journal.json')), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
