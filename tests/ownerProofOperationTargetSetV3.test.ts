import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeOwnerProofOperationTargetSetV3,
  isSingleDirectoryOwnerProofOperationV3,
  type OwnerProofOperationTargetV3,
} from '../server/receiptArchive/ownerProofOperationTargetSetV3.ts';
import type { NativeReceiptDirectoryCapability } from '../server/receiptArchive/nativeCapability.ts';

function directory(): NativeReceiptDirectoryCapability { return {} as NativeReceiptDirectoryCapability; }
function target(dir: NativeReceiptDirectoryCapability, role: OwnerProofOperationTargetV3['role'], name: string): OwnerProofOperationTargetV3 {
  return { directory: dir, role, name, expectedCurrentSha256: null, bytes: Buffer.from(name) };
}

test('backup create refuses to combine backup-directory effects with store-root proof receipts', () => {
  const backup = directory();
  const store = directory();
  const targets = [target(backup, 'backup_archive', 'backup-1.rebackup'), target(backup, 'backup_manifest', 'backup-1.manifest.json')];
  assert.equal(isSingleDirectoryOwnerProofOperationV3(targets), true);
  assert.throws(() => canonicalizeOwnerProofOperationTargetSetV3('backup_create', [
    ...targets, target(store, 'proof_effect_receipt', 'proof.receipt'),
  ]), /owner_proof_v3_cross_directory_recovery_required/);
});

test('checkpoint create accepts complete same-directory target roles', () => {
  const store = directory();
  const canonical = canonicalizeOwnerProofOperationTargetSetV3('checkpoint_create', [
    target(store, 'checkpoint_state', 'recursive-earth.json'),
    target(store, 'proof_effect_receipt', 'checkpoint-proof.receipt'),
  ]);
  assert.equal(canonical.entries.length, 2);
});

test('checkpoint restore refuses split store and displaced archive participants', () => {
  const store = directory();
  const displaced = directory();
  const targets = [
    target(store, 'checkpoint_state', 'recursive-earth.json'),
    target(displaced, 'displaced_archive', 'displaced.rebackup'),
    target(displaced, 'displaced_manifest', 'displaced.manifest.json'),
    target(store, 'proof_effect_receipt', 'restore-proof.receipt'),
  ];
  assert.equal(isSingleDirectoryOwnerProofOperationV3(targets), false);
  assert.throws(() => canonicalizeOwnerProofOperationTargetSetV3('checkpoint_restore', targets),
    /owner_proof_v3_cross_directory_recovery_required/);
});

test('operation role omissions and duplicates are rejected', () => {
  const store = directory();
  assert.throws(() => canonicalizeOwnerProofOperationTargetSetV3('backup_create', [
    target(store, 'backup_archive', 'backup.rebackup'),
    target(store, 'proof_effect_receipt', 'proof.receipt'),
  ]), /owner_proof_v3_operation_target_roles_invalid/);
});
