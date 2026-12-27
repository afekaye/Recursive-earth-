import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  atomicWriteFile,
  archiveOverflowAuditEntries,
  archiveDisplacedCheckpointRecords,
  createBackupBundle,
  createEncryptedBackupBundle,
  decryptAndVerifyEncryptedBackupInIsolation,
  recoverNativeEncryptedImportStages,
  readNativeEncryptedImportStagePayload,
  removeNativeEncryptedImportStage,
  MAX_BACKUP_COMPRESSED_BYTES,
  MAX_BACKUP_PLAINTEXT_BYTES,
  readVerifiedBackupState,
  recoverStateFromBackups,
  readArchivedAuditEntries,
  readAuditArchiveSummary,
  listBackupManifests,
  listQuarantinedFiles,
  reconcileAtomicWrite,
  sha256Hex,
  verifyBackupRestorability,
} from '../server/backupManager.ts';
import { RecursiveEarthStore } from '../server/store.ts';
import { hashSecret } from '../server/security.ts';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { readNativeBackupFile } from '../server/receiptArchive/nativeBackupOperations.ts';
import zlib from 'node:zlib';


function withPrimaryRenameFailure<T>(dataFile: string, action: () => T): { result: T; injected: boolean } {
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected primary persistence failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    return { result: action(), injected };
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
  }
}

function isolatedBackupState() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-integrity-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const state = (store as unknown as { state: unknown }).state;
  const backupDir = path.join(backupRoot, 'local');
  return { root, state, backupDir };
}

test('AT-25: newly published backup is read back and independently verified before return', () => {
  const fixture = isolatedBackupState();
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-25 publication verification',
    });

    assert.ok(manifest.last_verified_at, 'published manifest must record verification time');
    assert.ok(manifest.last_verification?.valid_and_recoverable);
    const verification = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(verification.valid_and_recoverable, true);
    assert.equal(verification.state_checksum_ok, true);
    assert.equal(verification.counts_match_manifest, true);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-26: archive tampering is rejected by independent read-back verification', () => {
  const fixture = isolatedBackupState();
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-26 tamper detection',
    });
    const archivePath = path.join(fixture.backupDir, manifest.archive_filename);
    const bytes = fs.readFileSync(archivePath);
    bytes[bytes.length - 1] = bytes[bytes.length - 1] ^ 0xff;
    fs.writeFileSync(archivePath, bytes);

    const verification = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(verification.valid_and_recoverable, false);
    assert.equal(verification.archive_checksum_ok, false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-27: manifest-declared oversized plaintext is rejected before decompression', () => {
  const fixture = isolatedBackupState();
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-27 decompression bound',
    });
    const manifestPath = path.join(fixture.backupDir, `${manifest.id}.manifest.json`);
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    parsed.raw_bytes = MAX_BACKUP_PLAINTEXT_BYTES + 1;
    fs.writeFileSync(manifestPath, JSON.stringify(parsed));

    const verification = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(verification.valid_and_recoverable, false);
    assert.equal(verification.manifest_ok, false);
    assert.ok(verification.errors.some((error) => error.includes('Manifest')));
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-28: backup archive digest is SHA-256 and the generated identifier is unique', () => {
  const fixture = isolatedBackupState();
  try {
    const first = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-28 first',
    });
    const second = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-28 second',
    });
    assert.notEqual(first.id, second.id);
    const archive = fs.readFileSync(path.join(fixture.backupDir, first.archive_filename));
    assert.equal(crypto.createHash('sha256').update(archive).digest('hex'), first.archive_sha256);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-29: global policy mutation is blocked when mandatory backup creation fails', () => {
  const fixture = isolatedBackupState();
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(fixture.root, 'policy-state.json'),
      backupRoot: path.join(fixture.root, 'policy-backups'),
    });
    const internals = store as unknown as {
      state: { policies: Record<string, unknown>; users: Array<{ role: string; id: string; email: string }> };
      createPreOperationBackup: (...args: unknown[]) => null;
    };
    internals.createPreOperationBackup = () => null;
    const owner = internals.state.users.find((user) => user.role === 'owner');
    assert.ok(owner);
    const before = JSON.stringify(internals.state);
    assert.throws(
      () => store.updatePolicies({ allow_new_descendants: false }, owner as never),
      /mandatory pre-operation backup failed/
    );
    assert.equal(JSON.stringify(internals.state), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-30: user governance mutation is rejected before changing permissions when backup fails', () => {
  const fixture = isolatedBackupState();
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(fixture.root, 'governance-state.json'),
      backupRoot: path.join(fixture.root, 'governance-backups'),
    });
    const internals = store as unknown as {
      state: { users: Array<{ role: string; id: string; email: string; permissions: Record<string, boolean> }> };
      createPreOperationBackup: (...args: unknown[]) => null;
    };
    internals.createPreOperationBackup = () => null;
    const owner = internals.state.users.find((user) => user.role === 'owner');
    const target = internals.state.users.find((user) => user.role !== 'owner');
    assert.ok(owner && target);
    const before = JSON.stringify(internals.state);
    const result = store.updateUserGovernance(
      target.id,
      { permissions: { can_share_external: true } },
      owner as never
    );
    assert.equal(result.ok, false);
    assert.match(result.error || '', /mandatory pre-operation backup failed/);
    assert.equal(JSON.stringify(internals.state), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-31: creation lifecycle mutation is rejected before applying overrides when backup fails', () => {
  const fixture = isolatedBackupState();
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(fixture.root, 'lifecycle-state.json'),
      backupRoot: path.join(fixture.root, 'lifecycle-backups'),
    });
    const internals = store as unknown as {
      state: { users: Array<{ role: string; id: string; email: string }>; creation_overrides?: Record<string, unknown> };
      createPreOperationBackup: (...args: unknown[]) => null;
    };
    internals.createPreOperationBackup = () => null;
    const owner = internals.state.users.find((user) => user.role === 'owner');
    assert.ok(owner);
    const before = JSON.stringify(internals.state);
    const result = store.updateCreationLifecycle('test-source', 'pause', owner as never);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /mandatory pre-operation backup failed/);
    assert.equal(JSON.stringify(internals.state), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-32: startup migration leaves the original state bytes unchanged when pre-migration backup fails', () => {
  const fixture = isolatedBackupState();
  try {
    const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
    const candidate = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    candidate.owner_email = 'invalid-owner-email';
    const originalCandidateBytes = Buffer.from(JSON.stringify(candidate, null, 2));
    fs.writeFileSync(dataFile, originalCandidateBytes);

    const backupRootBlocker = path.join(fixture.root, 'backup-root-is-a-file');
    fs.writeFileSync(backupRootBlocker, 'not a directory');

    assert.throws(
      () => new RecursiveEarthStore({ dataFile, backupRoot: backupRootBlocker }),
      /Startup migration blocked because mandatory pre-migration backup failed/
    );
    assert.deepEqual(fs.readFileSync(dataFile), originalCandidateBytes);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-33: persistence reports blocked writes as false and preserves existing state bytes', () => {
  const fixture = isolatedBackupState();
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(fixture.root, 'persistence-contract-state.json'),
      backupRoot: path.join(fixture.root, 'persistence-contract-backups'),
    });
    const internals = store as unknown as {
      dataFile: string;
      state: unknown;
      persistenceBlockedOnCorruption: boolean;
      lastPersistError: string | null;
      persistToDisk: () => boolean;
    };
    const before = fs.readFileSync(internals.dataFile);
    internals.persistenceBlockedOnCorruption = true;

    const persisted = internals.persistToDisk();

    assert.equal(persisted, false);
    assert.match(internals.lastPersistError || '', /blocked to protect unrecovered quarantined state/);
    assert.deepEqual(fs.readFileSync(internals.dataFile), before);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-34: failed last-good publication restores the exact primary and shadow bytes', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'paired-commit-state.json'),
    backupRoot: path.join(fixture.root, 'paired-commit-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    lastGoodFile: string;
    state: unknown;
    persistToDisk: () => boolean;
    lastPersistError: string | null;
    persistenceBlockedOnCorruption: boolean;
  };
  const originalPrimary = fs.readFileSync(internals.dataFile);
  const originalLastGood = fs.readFileSync(internals.lastGoodFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.lastGoodFile) {
        injected = true;
        const error = new Error('Injected .last-good rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const persisted = internals.persistToDisk();

    assert.equal(injected, true, 'failure must occur after primary publication');
    assert.equal(persisted, false);
    assert.deepEqual(fs.readFileSync(internals.dataFile), originalPrimary);
    assert.deepEqual(fs.readFileSync(internals.lastGoodFile), originalLastGood);
    assert.equal(internals.persistenceBlockedOnCorruption, false);
    assert.match(internals.lastPersistError || '', /original persistence files were restored/);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-35: failed user-governance persistence rolls back memory and suppresses remote profile sync', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'governance-commit-state.json'),
    backupRoot: path.join(fixture.root, 'governance-commit-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      users: Array<{ role: string; id: string; email: string; permissions: Record<string, boolean> }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  const target = internals.state.users.find((user) => user.role !== 'owner');
  assert.ok(owner && target);
  const targetId = target.id;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected primary state rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.updateUserGovernance(
      targetId,
      { role: 'restricted', permissions: { can_share_external: true } },
      owner as never
    );

    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected primary state rename failure/);
    const after: typeof internals.state = JSON.parse(JSON.stringify(internals.state));
    const before: typeof internals.state = JSON.parse(beforeState);
    const failedEvent = after.audit_logs.find((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
    assert.ok(failedEvent, 'persistence failure evidence remains in memory');
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'uncommitted governance state and success audit must be rolled back');
    assert.equal(internals.state.audit_logs.some((entry) => entry.event_type === 'USER_GOVERNANCE_UPDATED'), false);
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary, 'primary disk bytes remain unchanged');
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-36: failed global-policy persistence rolls back policy and hardware capability state', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'policy-commit-state.json'),
    backupRoot: path.join(fixture.root, 'policy-commit-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      policies: Record<string, unknown>;
      hardware_profiles: Array<Record<string, unknown>>;
      users: Array<{ role: string; id: string; email: string }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected policy primary rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => store.updatePolicies({ allow_quantum_hardware_connectors: true }, owner as never),
      /Injected policy primary rename failure/
    );

    assert.equal(injected, true);
    const after: typeof internals.state = JSON.parse(JSON.stringify(internals.state));
    const before: typeof internals.state = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'policy and hardware profile state must be rolled back');
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-37: startup migration aborts when migrated state cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const candidate = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  candidate.owner_email = 'invalid-owner-email';
  const originalBytes = Buffer.from(JSON.stringify(candidate, null, 2));
  fs.writeFileSync(dataFile, originalBytes);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected startup migration rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => new RecursiveEarthStore({
        dataFile,
        backupRoot: path.join(fixture.root, 'migration-commit-backups'),
      }),
      /Startup migration could not be committed to durable storage/
    );
    assert.equal(injected, true);
    assert.deepEqual(fs.readFileSync(dataFile), originalBytes);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-38: fresh initialization refuses to start when initial state cannot be persisted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-fresh-init-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected initial-state rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => new RecursiveEarthStore({
        dataFile,
        backupRoot: path.join(root, 'fresh-init-backups'),
      }),
      /Initial state could not be committed to durable storage/
    );
    assert.equal(injected, true);
    assert.equal(fs.existsSync(dataFile), false, 'failed initialization must not leave a partial primary state');
    assert.equal(fs.existsSync(`${dataFile}.last-good`), false);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-39: recovery from corrupt primary fails startup if recovered state cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const lastGoodFile = `${dataFile}.last-good`;
  const corruptBytes = Buffer.from('{ truncated-corrupt-primary');
  fs.writeFileSync(dataFile, corruptBytes);
  const originalLastGood = fs.readFileSync(lastGoodFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected recovered-primary rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => new RecursiveEarthStore({
        dataFile,
        backupRoot: path.join(fixture.root, 'corrupt-recovery-backups'),
      }),
      /Startup recovery after corruption could not be committed to durable storage/
    );
    assert.equal(injected, true);
    assert.equal(fs.existsSync(dataFile), false, 'failed recovery must not leave a partial primary');
    assert.deepEqual(fs.readFileSync(lastGoodFile), originalLastGood, 'verified .last-good remains unchanged');
    const quarantineDir = path.join(fixture.root, 'corrupt-recovery-backups', 'quarantine');
    assert.ok(fs.existsSync(quarantineDir));
    assert.ok(
      fs.readdirSync(quarantineDir).some((name) => fs.readFileSync(path.join(quarantineDir, name)).equals(corruptBytes)),
      'original corrupt bytes remain preserved in quarantine'
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-40: failed Owner claim persistence rolls back credentials and claim state', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'owner-claim-state.json'),
    backupRoot: path.join(fixture.root, 'owner-claim-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: { owner_email: string; owner_claimed: boolean; users: Array<{ role: string; id: string; email: string; password_hash: string }> };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  const oldSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const oldPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  let injected = false;
  process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'test-claim-secret-with-32-chars-minimum';
  delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected owner claim rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.claimOwnerPassword(internals.state.owner_email, 'StrongTestPassword123!', 'test-claim-secret-with-32-chars-minimum');
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected owner claim rename failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    before.audit_logs = before.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.equal(internals.state.owner_claimed, false);
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    if (oldSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = oldSecret;
    if (oldPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = oldPasscode;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-41: failed sector governance persistence rolls back the sector mutation', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'sector-commit-state.json'),
    backupRoot: path.join(fixture.root, 'sector-commit-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: { sectors: Array<{ id: string; governance_notes: string }>; users: Array<{ role: string; id: string; email: string }> };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  const sector = internals.state.sectors[0];
  assert.ok(owner && sector);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected sector rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    assert.throws(
      () => store.updateSector(sector.id, { governance_notes: 'uncommitted change' }, owner as never),
      /Injected sector rename failure/
    );
    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-42: failed RECOIN policy persistence rolls back all policy fields', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'recoin-policy-state.json'),
    backupRoot: path.join(fixture.root, 'recoin-policy-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: { recoin_policy: Record<string, unknown>; users: Array<{ role: string; id: string; email: string }> };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected RECOIN policy rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    assert.throws(
      () => store.updateRecoinPolicy({ enabled: false }, owner as never),
      /Injected RECOIN policy rename failure/
    );
    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-43: failed RECOIN transfer persistence restores balances and ledger atomically', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'recoin-transfer-state.json'),
    backupRoot: path.join(fixture.root, 'recoin-transfer-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      users: Array<{ role: string; id: string; email: string; display_name: string }>;
      recoin_wallets: Array<{ id: string; owner_type: string; earned_balance: number; balance: number; generosity_balance: number; frozen: boolean }>;
      recoin_ledger: Array<Record<string, unknown>>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    persistToDisk: () => boolean;
    ensureWallet: (...args: unknown[]) => unknown;
  };
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  internals.ensureWallet(
    `wallet-user-${owner.id}`,
    'user',
    owner.id,
    `${owner.display_name} (${owner.role})`,
    100000
  );
  const sourceWallet = internals.state.recoin_wallets.find((wallet) => wallet.id === `wallet-user-${owner.id}`);
  const treasury = internals.state.recoin_wallets.find((wallet) => wallet.owner_type === 'treasury');
  assert.ok(sourceWallet && treasury);
  sourceWallet.earned_balance = 100;
  sourceWallet.balance = 100;
  assert.equal(internals.persistToDisk(), true, 'fixture balance must be durably seeded before fault injection');

  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected RECOIN transfer rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.transferRecoin(
      { to_wallet_id: treasury.id, amount: 25, note: 'AT-43 atomic transfer' },
      owner as never
    );
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected RECOIN transfer rename failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'source/destination balances and ledger must be rolled back');
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-44: failed hydrated-state persistence restores local state and descendant seals', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'hydration-commit-state.json'),
    backupRoot: path.join(fixture.root, 'hydration-commit-backups'),
  });
  type HydrationTestState = {
    policies: Record<string, unknown>;
    descendants: Array<Record<string, unknown>>;
    audit_logs: Array<{ id: string; event_type: string }>;
  };
  const internals = store as unknown as {
    dataFile: string;
    state: HydrationTestState;
    commitHydratedState: (nextState: HydrationTestState) => { ok: boolean; error?: string };
  };
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const candidate: typeof internals.state = JSON.parse(beforeState);
  candidate.policies.allow_new_descendants = !Boolean(candidate.policies.allow_new_descendants);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected hydration commit rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = internals.commitHydratedState(candidate);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected hydration commit rename failure/);
    const after: typeof internals.state = JSON.parse(JSON.stringify(internals.state));
    const before: typeof internals.state = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed hydration must not replace the local in-memory state');
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-45: failed Login Coin persistence restores wallet, ledger, and idempotency state', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'login-coin-state.json'),
    backupRoot: path.join(fixture.root, 'login-coin-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      users: Array<{ role: string; id: string; email: string }>;
      recoin_wallets: Array<Record<string, unknown>>;
      recoin_ledger: Array<Record<string, unknown>>;
      awarded_login_session_ids: string[];
      login_award_timestamps: Record<string, string>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected Login Coin rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.awardLoginCoin(owner as never, 'session-at-45');
    assert.equal(injected, true);
    assert.equal(result.awarded, false);
    assert.equal(result.amount, 0);
    assert.match(result.reason, /Injected Login Coin rename failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed login reward must not leave wallet/ledger/idempotency changes');
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-46: failed verified RECOIN issuance restores wallet balances and ledger', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, 'verified-recoin-state.json'),
    backupRoot: path.join(fixture.root, 'verified-recoin-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      users: Array<{ role: string; id: string; email: string; display_name: string }>;
      recoin_wallets: Array<Record<string, unknown>>;
      recoin_ledger: Array<Record<string, unknown>>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(internals.dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === internals.dataFile) {
        injected = true;
        const error = new Error('Injected verified RECOIN rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.awardVerifiedRecoin({
      recipient: owner as never,
      amount: 25,
      reason: 'AT-46 verified issuance',
      verified_source_type: 'test_verification',
      verified_source_id: 'at-46',
      dedupeKey: 'at-46:verified-issuance',
      issuance_category: 'earned_coin',
    });
    assert.equal(injected, true);
    assert.equal(result.awardedAmount, 0);
    assert.equal(result.entry, null);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed issuance must not change wallets or ledger');
    assert.deepEqual(fs.readFileSync(internals.dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-65: failed user provisioning is rolled back and cannot report success', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'provision-commit-state.json');
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(fixture.root, 'provision-commit-backups'),
  });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      users: Array<{ role: string; id: string; email: string; permissions: Record<string, boolean> }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  internals.createPreOperationBackup = () => ({ id: 'test-pre-operation-backup' });
  const owner = internals.state.users.find((user) => user.role === 'owner');
  assert.ok(owner);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected provisioning primary rename failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.createLoveUser({
      email: 'rollback-provision@example.invalid',
      display_name: 'Rollback Provision Test',
      role: 'love',
      clearance_tier: 1,
      password: 'test-password-123',
      permissions: owner.permissions as never,
      actor: owner as never,
    });

    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected provisioning primary rename failure/);
    const after: typeof internals.state = JSON.parse(JSON.stringify(internals.state));
    const before: typeof internals.state = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'user, wallet, and success audit must be rolled back together');
    assert.equal(internals.state.users.some((user) => user.email === 'rollback-provision@example.invalid'), false);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-47: session revocation rolls back in-memory authorization when durable persistence fails', () => {
  const fixture = isolatedBackupState();
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(fixture.root, 'session-revocation-state.json'),
      backupRoot: path.join(fixture.root, 'session-revocation-backups'),
    });
    const internals = store as unknown as {
      dataFile: string;
      lastGoodFile: string;
      state: { revoked_session_ids: string[]; audit_logs: Array<{ id: string; event_type: string }> };
    };
    const sessionId = 'session-failure-injection';
    const primaryBefore = fs.readFileSync(internals.dataFile);
    const lastGoodBefore = fs.readFileSync(internals.lastGoodFile);

    // Force a pre-publication failure while capturing the paired recovery files.
    fs.rmSync(internals.lastGoodFile);
    fs.mkdirSync(internals.lastGoodFile);

    assert.equal(store.revokeSession(sessionId), false);
    assert.equal(store.isSessionRevoked(sessionId), false, 'failed revocation must not remain active in memory');
    assert.ok(
      internals.state.audit_logs.some((item) => item.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'failed persistence must retain its diagnostic audit'
    );
    assert.deepEqual(fs.readFileSync(internals.dataFile), primaryBefore, 'primary state bytes must remain unchanged');
    assert.ok(fs.statSync(internals.lastGoodFile).isDirectory(), 'injected last-good obstruction must remain untouched');
    assert.equal(lastGoodBefore.length > 0, true);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-48: successful session revocation survives store restart and is idempotent', () => {
  const fixture = isolatedBackupState();
  try {
    const dataFile = path.join(fixture.root, 'session-revocation-success-state.json');
    const backupRoot = path.join(fixture.root, 'session-revocation-success-backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const sessionId = 'session-durable-revocation';

    assert.equal(store.revokeSession(sessionId), true);
    assert.equal(store.revokeSession(sessionId), true, 'repeating an existing revocation should be idempotent');

    const reopened = new RecursiveEarthStore({ dataFile, backupRoot });
    assert.equal(reopened.isSessionRevoked(sessionId), true, 'revocation must survive reopening the store');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-49: failed connection-channel governance update restores permissions and does not report success', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'connection-governance-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'connection-governance-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      connection_channels: Array<{ id: string; status: string }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const channel = internals.state.connection_channels[0];
  assert.ok(channel);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected connection governance commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.updateConnectionChannelStatus(channel.id, { status: 'revoked' }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected connection governance commit failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'channel permissions and success audit must roll back together');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-50: failed IP exception grant is rolled back and cannot report success', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'ip-grant-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'ip-grant-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      ip_exceptions: Array<{ id: string; revoked: boolean }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const target = store.listUsersForOwner().find((user) => user.role !== 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected IP exception grant failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.grantIpException({
      user_id: target.id,
      scope: 'descendant_manifest',
      justification: 'AT-50 persistence failure injection',
      hours_valid: 1,
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected IP exception grant failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'exception grant and success audit must roll back together');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-51: failed IP exception revocation restores the prior access exception', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'ip-revoke-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'ip-revoke-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      ip_exceptions: Array<{ id: string; revoked: boolean }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const target = store.listUsersForOwner().find((user) => user.role !== 'owner')!;
  const granted = store.grantIpException({
    user_id: target.id,
    scope: 'descendant_manifest',
    justification: 'AT-51 setup',
    hours_valid: 1,
  }, owner);
  assert.equal(granted.ok, true);
  const exceptionId = granted.exception!.id;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected IP exception revoke failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.revokeIpException(exceptionId, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected IP exception revoke failure/);
    assert.equal(internals.state.ip_exceptions.find((item) => item.id === exceptionId)?.revoked, false);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed revocation must preserve the active exception and omit success audit');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-52: failed Anti-RE policy update restores the prior security policy', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'anti-re-policy-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'anti-re-policy-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      anti_re_policy: Record<string, unknown>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected Anti-RE policy commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.updateAntiRePolicy({ require_signed_descendants: false }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected Anti-RE policy commit failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'security policy and success audit must roll back together');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-53: failed Owner isolation release preserves the active security restriction', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'actor-isolation-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'actor-isolation-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      actor_isolations: Record<string, {
        actor_key: string;
        actor_email: string;
        reason: string;
        isolated_until: string;
        strike_count: number;
        active: boolean;
      }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    persistToDisk: () => boolean;
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const actorKey = 'at-53-isolated-actor';
  internals.state.actor_isolations[actorKey] = {
    actor_key: actorKey,
    actor_email: 'isolated@example.invalid',
    reason: 'AT-53 failure-injection isolation',
    isolated_until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    strike_count: 1,
    active: true,
  };
  assert.equal(internals.persistToDisk(), true);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected actor-isolation release failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.clearActorIsolation(actorKey, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected actor-isolation release failure/);
    assert.equal(internals.state.actor_isolations[actorKey].active, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed release must preserve isolation and omit success audit');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-54: failed Owner passkey metadata registration is rolled back', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'owner-passkey-register-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'owner-passkey-register-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      owner_passkeys: Array<{ id: string; label: string }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected Owner passkey registration failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.registerOwnerPasskeyMeta({ label: 'AT-54 device', rp_id: 'recursive.earth' }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.match(result.error || '', /Injected Owner passkey registration failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed metadata registration and success audit must roll back');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-55: failed Owner passkey metadata removal restores the prior metadata', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'owner-passkey-remove-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'owner-passkey-remove-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      owner_passkeys: Array<{ id: string; label: string }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const registered = store.registerOwnerPasskeyMeta({ label: 'AT-55 setup', rp_id: 'recursive.earth' }, owner);
  assert.equal(registered.ok, true);
  const passkeyId = registered.passkey!.id;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected Owner passkey removal failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.removeOwnerPasskeyMeta(passkeyId, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected Owner passkey removal failure/);
    assert.ok(internals.state.owner_passkeys.some((passkey) => passkey.id === passkeyId));
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed metadata removal must restore original metadata and omit success audit');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-56: AFEKAYE sessions are not retained or synchronized after local persistence failure', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'afekaye-session-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'afekaye-session-backups') });
  const internals = store as unknown as { dataFile: string; state: { afekaye_sessions: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> } };
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const session = { id: 'at-56-session', query: 'private investigation', created_at: new Date().toISOString() } as never;

  const attempt = withPrimaryRenameFailure(dataFile, () => store.addAfekayeSession(session));
  assert.equal(attempt.injected, true);
  assert.equal(attempt.result, false);
  assert.equal(internals.state.afekaye_sessions.some((item) => item.id === 'at-56-session'), false);
  const after = JSON.parse(JSON.stringify(internals.state));
  const before = JSON.parse(beforeState);
  after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
  assert.deepEqual(after, before);
  assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
});

test('AT-57: WILL sessions cannot report success after local persistence failure', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'will-session-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'will-session-backups') });
  const internals = store as unknown as { dataFile: string; state: { will_sessions: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> } };
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const session = { id: 'at-57-session', query: 'bounded guidance', created_at: new Date().toISOString() } as never;

  const attempt = withPrimaryRenameFailure(dataFile, () => store.addWillSession(session));
  assert.equal(attempt.injected, true);
  assert.equal(attempt.result, false);
  assert.equal(internals.state.will_sessions.some((item) => item.id === 'at-57-session'), false);
  const after = JSON.parse(JSON.stringify(internals.state));
  const before = JSON.parse(beforeState);
  after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
  assert.deepEqual(after, before);
  assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
});

test('AT-58: reverse-engineering cases are not remotely published after local persistence failure', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 're-case-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 're-case-backups') });
  const internals = store as unknown as { dataFile: string; state: { reverse_engineering_cases: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> } };
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const record = { id: 'at-58-re-case', title: 'failure injection' } as never;

  const attempt = withPrimaryRenameFailure(dataFile, () => store.addReverseEngineeringCase(record));
  assert.equal(attempt.injected, true);
  assert.equal(attempt.result, false);
  assert.equal(internals.state.reverse_engineering_cases.some((item) => item.id === 'at-58-re-case'), false);
  const after = JSON.parse(JSON.stringify(internals.state));
  const before = JSON.parse(beforeState);
  after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
  assert.deepEqual(after, before);
  assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
});

test('AT-59: quantum experiments are not remotely published after local persistence failure', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'quantum-experiment-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'quantum-experiment-backups') });
  const internals = store as unknown as { dataFile: string; state: { quantum_experiments: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> } };
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const record = { id: 'at-59-quantum-experiment', created_at: new Date().toISOString() } as never;

  const attempt = withPrimaryRenameFailure(dataFile, () => store.addQuantumExperiment(record));
  assert.equal(attempt.injected, true);
  assert.equal(attempt.result, false);
  assert.equal(internals.state.quantum_experiments.some((item) => item.id === 'at-59-quantum-experiment'), false);
  const after = JSON.parse(JSON.stringify(internals.state));
  const before = JSON.parse(beforeState);
  after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
  assert.deepEqual(after, before);
  assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
});


test('AT-66: governed channel probe fails closed when quota usage cannot be durably committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'channel-probe-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'channel-probe-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      connection_channels: Array<{ id: string; usage_count?: number; last_connected_at?: string | null }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const channelId = '70000000-0000-4000-8000-000000000001';
  const channel = internals.state.connection_channels.find((item) => item.id === channelId)!;
  assert.ok(channel);
  const before = structuredClone(channel);
  const originalRename = fs.renameSync;
  let injected = false;
  let injectedAttempts = 0;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (String(newPath) === dataFile) {
        injected = true;
        injectedAttempts += 1;
        const error = new Error('Injected channel quota commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.invokeGovernedChannelProbe(channelId, 'read', owner);
    assert.equal(injected, true);
    assert.ok(injectedAttempts >= 1, 'persistent failure must reach the primary commit path');
    assert.equal(result.ok, false, 'a probe must not be reported successful without durable quota accounting');
    assert.equal(result.evaluation.allowed, false);
    assert.deepEqual(
      internals.state.connection_channels.find((item) => item.id === channelId),
      before,
      'failed probe must roll back usage counters and last-connected timestamp'
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-67: failed ecosystem governance persistence restores the prior runtime and policy configuration', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'ecosystem-governance-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'ecosystem-governance-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: { ecosystem_configs: { positive: Record<string, unknown> } };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const before = structuredClone(internals.state.ecosystem_configs.positive);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected ecosystem governance commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.updateEcosystemConfig('positive', { status: 'paused', allow_destructive_sandbox: true }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected ecosystem governance commit failure/);
    assert.deepEqual(internals.state.ecosystem_configs.positive, before);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-60: failed sector creation restores state and suppresses remote publication', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'sector-create-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'sector-create-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: { sectors: Array<{ code: string }>; audit_logs: Array<{ event_type: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected sector creation commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(() => store.createSector({
      code: 'AT60-FAILURE-SECTOR',
      name: 'Synthetic failure sector',
      description: 'Isolated persistence regression fixture.',
      access_policy: 'owner_only',
      governance_notes: 'No production resources.',
    }, owner), /Injected sector creation commit failure/);

    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed sector creation must not remain in memory or retain its success audit');
    assert.equal(internals.state.sectors.some((sector) => sector.code === 'AT60-FAILURE-SECTOR'), false);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'primary state bytes must remain unchanged');
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-61: actor isolation expiry remains active when its durable release write fails', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'isolation-expiry-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'isolation-expiry-backups') });
  const internals = store as unknown as {
    dataFile: string;
    state: {
      actor_isolations: Record<string, { active: boolean; isolated_until: string }>;
      audit_logs: Array<{ event_type: string }>;
    };
  };
  const actorKey = 'synthetic-actor-at-61';
  internals.state.actor_isolations[actorKey] = {
    active: true,
    isolated_until: '2000-01-01T00:00:00.000Z',
  };
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected isolation expiry commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.getActiveActorIsolation(actorKey);
    assert.equal(injected, true);
    assert.ok(result, 'failed durable expiry must not release actor isolation');
    assert.equal(result.active, true);
    assert.equal(internals.state.actor_isolations[actorKey].active, true);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-62: failed desktop-preference persistence restores the prior preferences and preserves primary bytes', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'desktop-preferences-state.json');
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(fixture.root, 'desktop-preferences-backups'),
  });
  const internals = store as unknown as {
    state: { desktop_preferences?: Record<string, unknown> };
  };
  const beforePreferences = structuredClone(internals.state.desktop_preferences || {});
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected desktop preference commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => store.updateDesktopPreferences('synthetic-desktop-user', {
        theme: 'quantum-cryostat',
        compact_dock: true,
      }),
      /Injected desktop preference commit failure|Desktop preference update was not committed/
    );
    assert.equal(injected, true, 'the primary-file publication failure must be injected');
    assert.deepEqual(
      internals.state.desktop_preferences || {},
      beforePreferences,
      'uncommitted desktop preferences must be rolled back in memory'
    );
    assert.deepEqual(
      fs.readFileSync(dataFile),
      beforePrimary,
      'failed preference persistence must preserve the exact primary bytes'
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-68: failed remote hydration-conflict acceptance restores descendant data and its seal', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'hydration-conflict-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'hydration-conflict-backups') });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ id: string; name: string; version: string }>;
      sync_conflicts: Array<Record<string, unknown>>;
      audit_logs: Array<{ event_type: string }>;
    };
    descendantSeals: Map<string, unknown>;
  };
  if (!Array.isArray(internals.state.sync_conflicts)) internals.state.sync_conflicts = [];
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const local = internals.state.descendants[0];
  assert.ok(local, 'fixture must contain a descendant');
  const originalSeal = internals.descendantSeals.get(local.id);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const conflictId = 'at-68-conflict';
  internals.state.sync_conflicts.unshift({
    id: conflictId,
    entity_type: 'descendant',
    entity_id: local.id,
    conflict_kind: 'divergent',
    resolved: false,
    remote_snapshot: { ...structuredClone(local), name: 'Remote candidate must not win', version: '99.0.0' },
  });
  const stateWithConflict = JSON.stringify(internals.state);
  const primaryWithConflict = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected conflict resolution commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.resolveHydrationConflict(conflictId, 'accepted_remote', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected conflict resolution commit failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(stateWithConflict);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'uncommitted remote snapshot and conflict resolution must be rolled back');
    assert.equal(internals.state.descendants.find((item) => item.id === local.id)?.name, local.name);
    assert.deepEqual(internals.descendantSeals.get(local.id), originalSeal);
    assert.deepEqual(fs.readFileSync(dataFile), primaryWithConflict);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-69: failed checkpoint creation does not report or retain an uncommitted checkpoint', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'checkpoint-create-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'checkpoint-create-backups') });
  const internals = store as unknown as {
    state: { ecosystem_checkpoints?: Array<{ label: string }>; audit_logs: Array<{ event_type: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected checkpoint creation commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.createEcosystemCheckpoint('positive', 'AT-69 synthetic checkpoint', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected checkpoint creation commit failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.equal(internals.state.ecosystem_checkpoints?.some((item) => item.label === 'AT-69 synthetic checkpoint'), false);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-70: failed checkpoint restoration restores state, wallet changes, and descendant seals', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'checkpoint-restore-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'checkpoint-restore-backups') });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ id: string; name: string; ecosystem_face?: 'positive' | 'negative' }>;
      ecosystem_checkpoints: Array<Record<string, unknown>>;
      audit_logs: Array<{ event_type: string }>;
    };
    descendantSeals: Map<string, unknown>;
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  // Isolate the restore commit failure from the separately tested pre-operation backup/audit commit.
  internals.createPreOperationBackup = () => ({ id: 'at-70-pre-restore-backup' });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const local = internals.state.descendants[0];
  assert.ok(local, 'fixture must contain a descendant');
  const face = local.ecosystem_face || 'positive';
  const synthetic = { ...structuredClone(local), id: 'at-70-restored-descendant', name: 'Synthetic checkpoint descendant' };
  const checkpointId = 'at-70-checkpoint';
  internals.state.ecosystem_checkpoints.unshift({
    id: checkpointId,
    ecosystem_face: face,
    label: 'AT-70 synthetic restore',
    created_by: owner.email,
    created_at: new Date().toISOString(),
    sync_revision: 1,
    snapshot_summary: { descendants_count: 1, experiments_count: 0, channels_count: 0 },
    descendant_snapshots: [...internals.state.descendants.filter((item) => (item.ecosystem_face || 'positive') === face).map((item) => structuredClone(item)), synthetic],
  });
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeSeals = new Map(internals.descendantSeals);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected checkpoint restore commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.restoreEcosystemCheckpoint(checkpointId, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /Injected checkpoint restore commit failure/);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed restore must roll back descendants, UCRE, wallets, revisions and checkpoint metadata');
    assert.equal(internals.state.descendants.some((item) => item.id === synthetic.id), false);
    assert.deepEqual([...internals.descendantSeals], [...beforeSeals]);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-71: failed descendant creation rolls back lineage, UCRE, wallet, reward ledger and seal state', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'descendant-create-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'descendant-create-backups') });
  const internals = store as unknown as {
    state: {
      sectors: Array<{ id: string }>;
      descendants: Array<{ id: string }>;
      ucre_records: Array<{ creation_id: string }>;
      recoin_wallets: Array<{ id: string; balance: number }>;
      recoin_ledger: Array<{ id: string }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    descendantSeals: Map<string, unknown>;
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const sector = internals.state.sectors[0];
  assert.ok(sector, 'fixture must contain a sector');
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeSeals = new Map(internals.descendantSeals);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected descendant creation commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.createDescendant({
      name: 'AT-71 synthetic descendant',
      purpose: 'Isolated persistence rollback coverage.',
      sector_id: sector.id,
      ecosystem_face: 'positive',
      access_policy: 'owner_only',
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'isolated-test-runtime',
      modules: ['CoreIdentity'],
    }, owner);

    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed descendant creation must roll back its dependent local records');
    assert.deepEqual([...internals.descendantSeals], [...beforeSeals]);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-72: failed descendant evolution restores version history, revision and signed manifest', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'descendant-evolve-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'descendant-evolve-backups') });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ id: string; version: string; version_history: unknown[] }>;
      audit_logs: Array<{ id: string; event_type: string }>;
    };
    descendantSeals: Map<string, unknown>;
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const descendant = internals.state.descendants[0];
  assert.ok(descendant, 'fixture must contain a descendant');
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeSeals = new Map(internals.descendantSeals);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected descendant evolution commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.evolveDescendantVersion(descendant.id, {
      new_version: '99.0.0',
      changelog: 'Synthetic failed evolution.',
      lock_export: true,
    }, owner);

    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed evolution must not retain version, permission or revision changes');
    assert.deepEqual([...internals.descendantSeals], [...beforeSeals]);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-73: failed social community creation rolls back the community and its success audit', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'social-community-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'social-community-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected social community commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.createSocialCommunity({ name: 'AT-73 isolated community', description: 'Synthetic test.', visibility: 'owner_only' }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-74: failed social message posting cannot report success or retain a message', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'social-message-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'social-message-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const community = store.createSocialCommunity({ name: 'AT-74 community', description: 'Synthetic test.', visibility: 'owner_only' }, owner);
  assert.equal(community.ok, true);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected social message commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.postSocialMessage(community.community!.id, 'Synthetic failed post.', 'internal_network', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-75: failed social moderation restores the prior moderation flag and audit history', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'social-moderation-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'social-moderation-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const community = store.createSocialCommunity({ name: 'AT-75 community', description: 'Synthetic test.', visibility: 'owner_only' }, owner);
  const posted = store.postSocialMessage(community.community!.id, 'Synthetic moderation target.', 'internal_network', owner);
  assert.equal(posted.ok, true);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected moderation commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.moderateSocialMessage(posted.message!.id, true, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-76: failed full-launch sunset restores launch governance and sponsorship statuses', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'launch-sunset-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'launch-sunset-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const request = store.createSponsorshipRequest({
    sponsor_name: 'AT-76 synthetic sponsor',
    category: 'research_grant',
    target_scope: 'isolated test',
    requested_support: 'none',
  }, owner);
  assert.equal(request.ok, true);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected launch sunset commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.declareLaunchStatus('full_launch_operational', 'Synthetic rollback test.', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-77: failed sponsorship request creation restores records and its success audit', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'sponsorship-request-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'sponsorship-request-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected sponsorship request commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.createSponsorshipRequest({
      sponsor_name: 'AT-77 synthetic sponsor',
      category: 'research_grant',
      target_scope: 'isolated test',
      requested_support: 'none',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-78: failed creation lifecycle commit restores overrides and descendant security state', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'creation-lifecycle-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'creation-lifecycle-backups') });
  const internals = store as unknown as {
    state: { descendants: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> };
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  // The mandatory pre-operation backup has independent coverage; isolate the lifecycle commit here.
  internals.createPreOperationBackup = () => ({ id: 'at-78-pre-operation-backup' });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const descendant = internals.state.descendants[0];
  assert.ok(descendant, 'fixture must contain a descendant');
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected creation lifecycle commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.updateCreationLifecycle(descendant.id, 'quarantine', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed lifecycle update must restore overrides and protected descendant state');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-79: failed NEGATIVE challenge commit rolls back challenge, reward wallet, ledger and audit', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'negative-challenge-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'negative-challenge-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected NEGATIVE challenge commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.executeNegativeChallenge({
      target_scope: 'Synthetic architecture boundary',
      target_title: 'AT-79 failure-injection target',
      challenge_thesis: 'The proposed boundary needs a second independent failure-domain verification before promotion.',
      severity: 'high',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed challenge must not retain reward or challenge state');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-80: failed LOVE contribution commit rolls back ULVEES, valuation, wallet and reward ledger', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'love-contribution-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'love-contribution-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected LOVE contribution commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.submitLoveContribution({
      love_category: 'solution',
      title: 'AT-80 synthetic solution',
      description: 'A detailed synthetic contribution used only to test atomic local persistence rollback.',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed LOVE contribution must not retain dependent economic records');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-81: failed Atomic Earth project creation rolls back linked UCRE DNA and digital twin', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'atomic-project-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'atomic-project-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected Atomic Earth project commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.createAtomicProject({
      title: 'AT-81 synthetic atomic project',
      scale_level: 'atomic',
      epistemic_status: 'simulation',
      atomic_model_summary: 'Synthetic simulation-only project for rollback testing.',
      materials_spec: ['synthetic material'],
      safety_constraints: ['No physical hardware'],
      machine_name: 'Synthetic test rig',
      bom_items: ['synthetic component'],
      manufacturing_plan: 'Simulation only.',
      cnc_or_instruction_program: 'SIMULATED ONLY',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed project creation must not retain UCRE, project, twin or audit records');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-82: failed Atomic Earth lifecycle commit restores project, UCRE and twin telemetry', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'atomic-lifecycle-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'atomic-lifecycle-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createAtomicProject({
    title: 'AT-82 synthetic lifecycle project',
    scale_level: 'atomic',
    epistemic_status: 'simulation',
    atomic_model_summary: 'Synthetic lifecycle fixture.',
    materials_spec: ['synthetic material'],
    safety_constraints: ['No physical hardware'],
    machine_name: 'Synthetic lifecycle rig',
    bom_items: ['synthetic component'],
    manufacturing_plan: 'Simulation only.',
    cnc_or_instruction_program: 'SIMULATED ONLY',
  }, owner);
  assert.equal(created.ok, true);
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected Atomic lifecycle commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.advanceAtomicLifecycle(created.project!.id, 'simulated', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed lifecycle change must restore project, UCRE and digital twin together');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-83: failed reinvestment commit does not retain an uncommitted allocation', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'reinvestment-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'reinvestment-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected reinvestment commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.recordReinvestment({
      source_creation: 'AT-83 synthetic source',
      income_units: 100,
      reinvestment_target: 'Synthetic isolated target',
      allocation_pct: 25,
      notes: 'Failure-injection only.',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-84: failed value asset registration throws a persistence failure and restores the registry', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'value-registry-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'value-registry-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected value registry commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    assert.throws(() => store.registerValueAsset({
      title: 'AT-84 synthetic value asset',
      asset_kind: 'creation',
      valuation_units: 10,
      valuation_method: 'Synthetic isolated valuation',
      evidence: ['Failure injection only.'],
    }, owner), (error: Error & { persistenceFailed?: boolean }) => error.persistenceFailed === true);
    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-85: failed standalone UCRE registration throws a persistence failure and restores Creation DNA', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'ucre-record-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'ucre-record-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected UCRE record commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    assert.throws(() => store.createUcreRecord({
      creation_title: 'AT-85 synthetic UCRE',
      creation_type: 'synthetic_test',
      domain_classification: 'digital',
      purpose: 'Isolated persistence rollback coverage.',
      structure: 'Test structure',
      components: ['component-a'],
      relationships: [],
      dependencies: [],
      inputs: [],
      outputs: [],
      lifecycle_stage: 'designed',
      physical_validation_required: false,
    }, owner), (error: Error & { persistenceFailed?: boolean }) => error.persistenceFailed === true);
    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-86: failed NEGATIVE sandbox commit rolls back simulation and verified reward', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'negative-sandbox-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'negative-sandbox-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected NEGATIVE sandbox commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.runNegativeSandboxSimulation({
      scenario_type: 'failure_cascade',
      title: 'AT-86 isolated sandbox',
      target_model: 'Synthetic recovery model',
    }, owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed sandbox run must not retain simulation or reward records');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-87: failed BALANCE evaluation commit throws and restores report, wallet and ledger', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'balance-evaluation-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'balance-evaluation-backups') });
  const internals = store as unknown as { state: { audit_logs: Array<{ event_type: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected BALANCE evaluation commit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    assert.throws(() => store.createBalanceComparison({
      title: 'AT-87 synthetic balance evaluation',
      topic: 'Atomic persistence rollback',
      evaluation_scope: 'ecosystem',
    }, owner), (error: Error & { persistenceFailed?: boolean }) => error.persistenceFailed === true);
    assert.equal(injected, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed BALANCE evaluation must not retain report or reward records');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-88: failed descendant creation rolls back lineage, UCRE, wallet, RECOIN and seal', () => {
  const fixture = isolatedBackupState();
  const store = new RecursiveEarthStore({
    dataFile: path.join(fixture.root, '.recursive-earth-state.json'),
    backupRoot: path.join(fixture.root, 'backups'),
  });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string }> };
    descendantSeals: Map<string, string>;
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforeState = JSON.stringify(internals.state);
  const beforePrimary = fs.readFileSync(path.join(fixture.root, '.recursive-earth-state.json'));
  const beforeLastGood = fs.readFileSync(path.join(fixture.root, '.recursive-earth-state.json.last-good'));
  const beforeSeals = new Map(internals.descendantSeals);
  try {
    const { result, injected } = withPrimaryRenameFailure(
      path.join(fixture.root, '.recursive-earth-state.json'),
      () => store.createDescendant({
        name: 'AT-88 failed descendant',
        purpose: 'Synthetic persistence rollback coverage.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        access_policy: 'owner_only',
        permissions: {
          allow_fork: false,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'isolated-test-runtime',
        modules: ['CoreIdentity'],
      }, owner),
    );
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed descendant creation must not retain lineage, UCRE, wallet or RECOIN changes');
    assert.deepEqual(internals.descendantSeals, beforeSeals, 'failed descendant creation must restore signed-seal registry');
    assert.deepEqual(fs.readFileSync(path.join(fixture.root, '.recursive-earth-state.json')), beforePrimary);
    assert.deepEqual(fs.readFileSync(path.join(fixture.root, '.recursive-earth-state.json.last-good')), beforeLastGood);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-89: failed descendant evolution restores version history, export policy, revision and seal', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string }> };
    descendantSeals: Map<string, string>;
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  try {
    const created = store.createDescendant({
      name: 'AT-89 evolution fixture',
      purpose: 'Synthetic version evolution fixture.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      access_policy: 'owner_only',
      permissions: {
        allow_fork: false,
        allow_export: true,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'isolated-test-runtime',
      modules: ['CoreIdentity'],
    }, owner);
    assert.equal(created.ok, true);
    assert.ok(created.descendant);
    const beforeState = JSON.stringify(internals.state);
    const beforePrimary = fs.readFileSync(dataFile);
    const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
    const beforeSeals = new Map(internals.descendantSeals);
    const { result, injected } = withPrimaryRenameFailure(dataFile, () => store.evolveDescendantVersion(
      created.descendant!.id,
      { new_version: '2.0.0', changelog: 'Synthetic failed release.', lock_export: true },
      owner,
    ));
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    const after = JSON.parse(JSON.stringify(internals.state));
    const before = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, before, 'failed version evolution must not retain version or export-policy changes');
    assert.deepEqual(internals.descendantSeals, beforeSeals, 'failed version evolution must restore the prior signature');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
    assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-91: failed expired-channel diagnostic persistence restores the prior channel record', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'channel-expiry-diagnostic-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'channel-expiry-diagnostic-backups') });
  const internals = store as unknown as { state: { connection_channels: Array<{ id: string }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const channelId = '70000000-0000-4000-8000-000000000001';
  const configured = store.updateConnectionChannelStatus(channelId, {
    status: 'approved',
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  }, owner);
  assert.equal(configured.ok, true);
  const before = structuredClone(internals.state.connection_channels.find((item) => item.id === channelId));
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected expired-channel diagnostic failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.invokeGovernedChannelProbe(channelId, 'read', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(internals.state.connection_channels.find((item) => item.id === channelId), before);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-92: failed revoked-channel denial commit restores diagnostic state and audit history', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'channel-revoked-diagnostic-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'channel-revoked-diagnostic-backups') });
  const internals = store as unknown as {
    state: { connection_channels: Array<{ id: string }>; audit_logs: Array<{ event_type: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const channelId = '70000000-0000-4000-8000-000000000001';
  assert.equal(store.updateConnectionChannelStatus(channelId, { status: 'revoked' }, owner).ok, true);
  const beforeState = JSON.stringify(internals.state);
  const before = structuredClone(internals.state.connection_channels.find((item) => item.id === channelId));
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected revoked-channel diagnostic failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.invokeGovernedChannelProbe(channelId, 'read', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(internals.state.connection_channels.find((item) => item.id === channelId), before);
    const after = JSON.parse(JSON.stringify(internals.state));
    const prior = JSON.parse(beforeState);
    assert.ok(after.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    after.audit_logs = after.audit_logs.filter((entry: { event_type: string }) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
    assert.deepEqual(after, prior);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-90: failed read-permission denial diagnostic restores the channel without widening access', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'channel-read-denial-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'channel-read-denial-backups') });
  const internals = store as unknown as { state: { connection_channels: Array<{ id: string; can_read?: boolean }> } };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const channelId = '70000000-0000-4000-8000-000000000001';
  assert.equal(store.updateConnectionChannelStatus(channelId, { status: 'approved', can_read: false }, owner).ok, true);
  const before = structuredClone(internals.state.connection_channels.find((item) => item.id === channelId));
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected read-denial diagnostic failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.invokeGovernedChannelProbe(channelId, 'read', owner);
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(internals.state.connection_channels.find((item) => item.id === channelId), before);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-93: failed offline descendant replay preserves failure diagnostics and does not mark transaction processed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'backups') });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ name: string }>;
      audit_logs: Array<{ event_type: string }>;
      processed_tx_ids?: string[];
      sync_revisions: { descendants: number };
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const transactionId = 'at-90-offline-descendant-transaction';
  const mutations = [{
    id: 'at-90-offline-mutation',
    actor_id: owner.id,
    transaction_id: transactionId,
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'AT-90 offline descendant', purpose: 'Failure injection test.' },
    base_revision: internals.state.sync_revisions.descendants,
  }] as unknown as Parameters<RecursiveEarthStore['reconcileOfflineMutations']>[0];

  try {
    const { result, injected } = withPrimaryRenameFailure(
      dataFile,
      () => store.reconcileOfflineMutations(mutations, owner),
    );
    assert.equal(injected, true);
    assert.equal(result.results[0]?.status, 'error');
    assert.equal(result.results[0]?.persistence_failed, true);
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.equal(internals.state.descendants.some((item) => item.name === 'AT-90 offline descendant'), false);
    assert.equal(internals.state.processed_tx_ids?.includes(transactionId) ?? false, false);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8')) as typeof internals.state;
    assert.ok(persisted.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.equal(persisted.descendants.some((item) => item.name === 'AT-90 offline descendant'), false);
    assert.equal(persisted.processed_tx_ids?.includes(transactionId) ?? false, false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-94: failed offline descendant replay remains rejected after reopening the store', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const backupRoot = path.join(fixture.root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ name: string }>;
      audit_logs: Array<{ event_type: string }>;
      processed_tx_ids?: string[];
      sync_revisions: { descendants: number };
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const transactionId = 'at-94-offline-descendant-transaction';
  const mutation = [{
    id: 'at-94-offline-mutation',
    actor_id: owner.id,
    transaction_id: transactionId,
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'AT-94 offline descendant', purpose: 'Restart recovery failure injection test.' },
    base_revision: internals.state.sync_revisions.descendants,
  }] as unknown as Parameters<RecursiveEarthStore['reconcileOfflineMutations']>[0];

  try {
    const { result, injected } = withPrimaryRenameFailure(
      dataFile,
      () => store.reconcileOfflineMutations(mutation, owner),
    );
    assert.equal(injected, true);
    assert.equal(result.results[0]?.status, 'error');

    const reopened = new RecursiveEarthStore({ dataFile, backupRoot });
    const reopenedState = (reopened as unknown as { state: typeof internals.state }).state;
    assert.ok(
      reopenedState.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the durable failure diagnostic must survive process/store reconstruction',
    );
    assert.equal(
      reopenedState.descendants.some((item) => item.name === 'AT-94 offline descendant'),
      false,
      'the uncommitted descendant must not appear after reopening',
    );
    assert.equal(
      reopenedState.processed_tx_ids?.includes(transactionId) ?? false,
      false,
      'the rejected transaction must remain eligible for explicit retry/reconciliation',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-110: failed restore-candidate primary write is detected by its explicit commit result and preserves both recovery files', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const lastGoodFile = `${dataFile}.last-good`;
  const internals = fixture as unknown as { state: Record<string, unknown> };
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(fixture.root, 'restore-candidate-backups'),
  });
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeLastGood = fs.readFileSync(lastGoodFile);
  const candidate = structuredClone(internals.state);
  (candidate as Record<string, unknown>).owner_email = 'restore-candidate@example.invalid';
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected restore-candidate primary write failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const committed = (store as unknown as {
      persistToDisk: (state: unknown, options: { skipLastGood: boolean; allowRestoreCommit: boolean }) => boolean;
    }).persistToDisk(candidate, { skipLastGood: true, allowRestoreCommit: true });

    assert.equal(injected, true);
    assert.equal(committed, false, 'failed restore candidate must be detected from the commit result');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'failed candidate must not replace primary state');
    assert.deepEqual(fs.readFileSync(lastGoodFile), beforeLastGood, '.last-good must remain untouched during phase one');
    assert.match(
      (store as unknown as { lastPersistError: string | null }).lastPersistError || '',
      /Injected restore-candidate primary write failure/
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-96: successful local authentication fails closed when its security audit cannot be persisted', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'backups') });
  const internals = store as unknown as {
    state: {
      users: Array<{ email: string; role: string; password_hash: string | null }>;
      audit_logs: Array<{ event_type: string }>;
    };
  };
  const owner = internals.state.users.find((user) => user.role === 'owner')!;
  owner.password_hash = hashSecret('AT-95 synthetic owner password');
  const beforeDisk = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(
      dataFile,
      () => store.authenticateUser(owner.email, 'AT-95 synthetic owner password'),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false, 'authentication must not succeed without a durable success audit');
    assert.match(attempt.result.error || '', /audit could not be committed to durable storage/i);
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the in-memory failure diagnostic must remain visible to the active process',
    );
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'OWNER_SIGNED_IN'),
      false,
      'a failed durable-only success audit must not linger in memory for a later unrelated write',
    );
    assert.deepEqual(fs.readFileSync(dataFile), beforeDisk, 'failed audit commit must not alter the prior durable state');

    const reopened = new RecursiveEarthStore({
      dataFile,
      backupRoot: path.join(fixture.root, 'backups'),
    });
    const reopenedAudit = (reopened as unknown as { state: typeof internals.state }).state.audit_logs;
    assert.equal(
      reopenedAudit.some((entry) => entry.event_type === 'OWNER_SIGNED_IN'),
      false,
      'a successful-authentication audit must not appear after a failed durable commit',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-111: protected policy mutation aborts when its pre-operation backup audit cannot be durably committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(fixture.root, 'pre-operation-audit-backups'),
  });
  const internals = store as unknown as {
    state: { policies: Record<string, unknown>; audit_logs: Array<{ event_type: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforePolicies = structuredClone(internals.state.policies);
  const beforePrimary = fs.readFileSync(dataFile);
  const originalRename = fs.renameSync;
  let injected = false;

  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected pre-operation audit persistence failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(
      () => store.updatePolicies({ allow_new_descendants: false }, owner),
      /mandatory pre-operation backup failed/
    );
    assert.equal(injected, true);
    assert.deepEqual(internals.state.policies, beforePolicies, 'policy mutation must not proceed without a durable backup audit');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'failed backup audit must not change the primary state bytes');
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the persistence failure diagnostic must remain visible in memory'
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-97: descendant export is withheld when its success audit cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const backupRoot = path.join(fixture.root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createDescendant({
    name: 'AT-97 export audit fixture',
    purpose: 'Isolated export audit persistence test.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'owner_only',
    permissions: {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    },
    protected_resources: [],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const beforeDisk = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(
      dataFile,
      () => store.attemptDescendantExport(created.descendant!.id, owner),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.match(attempt.result.error || '', /security audit could not be committed/i);
    assert.deepEqual(fs.readFileSync(dataFile), beforeDisk);

    const reopened = new RecursiveEarthStore({ dataFile, backupRoot });
    const audit = (reopened as unknown as { state: { audit_logs: Array<{ event_type: string }> } }).state.audit_logs;
    assert.equal(audit.some((entry) => entry.event_type === 'DESCENDANT_EXPORTED'), false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-98: contained descendant launch is withheld when its success audit cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const backupRoot = path.join(fixture.root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createDescendant({
    name: 'AT-98 launch audit fixture',
    purpose: 'Isolated launch audit persistence test.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'owner_only',
    permissions: {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    },
    protected_resources: [],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const beforeDisk = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(
      dataFile,
      () => store.launchDescendantContained(created.descendant!.id, owner),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.match(attempt.result.error || '', /security audit could not be committed/i);
    assert.deepEqual(fs.readFileSync(dataFile), beforeDisk);

    const reopened = new RecursiveEarthStore({ dataFile, backupRoot });
    const audit = (reopened as unknown as { state: { audit_logs: Array<{ event_type: string }> } }).state.audit_logs;
    assert.equal(audit.some((entry) => entry.event_type === 'DESCENDANT_CONTAINED_LAUNCH'), false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-95: failed standalone audit cannot hitchhike on a later successful state commit', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'standalone-audit-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'standalone-audit-backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string; details?: string }> };
  };
  const beforePrimary = fs.readFileSync(dataFile);
  const auditDetails = 'AT-95 synthetic standalone durable audit';
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.recordAuditDurably({
        actor_id: null,
        actor_email: 'synthetic@test.invalid',
        event_type: 'AT95_SYNTHETIC_DURABLE_AUDIT',
        severity: 'info',
        resource_type: 'test',
        resource_id: 'at-95',
        outcome: 'allowed',
        details: auditDetails,
      })
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.persisted, false);
    assert.ok(!internals.state.audit_logs.some((entry) => entry.details === auditDetails),
      'failed standalone audit must be removed from memory');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary,
      'failed standalone audit must not alter the primary state bytes');

    const later = store.addQuantumExperiment({
      id: 'at-95-follow-up-experiment',
      created_at: new Date().toISOString(),
    } as never);
    assert.equal(later, true, 'subsequent independent state mutation should still be possible');
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.ok(!persisted.audit_logs.some((entry: { details?: string }) => entry.details === auditDetails),
      'a later successful commit must not accidentally publish the failed standalone audit');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});



test('AT-112: direct connection evaluation fails closed when its allowed-decision audit cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'connection-evaluation-backups') });
  const internals = store as unknown as {
    state: {
      descendants: Array<{ id: string }>;
      sectors: Array<{ id: string }>;
      audit_logs: Array<{ event_type: string }>;
    };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const descendant = internals.state.descendants[0];
  const sector = internals.state.sectors[0];
  assert.ok(descendant, 'fixture must include a descendant');
  assert.ok(sector, 'fixture must include a sector');
  const beforeDisk = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.evaluateConnectionRequest({
        direction: 'internal_to_internal',
        source_kind: 'descendant_app',
        source_id: descendant.id,
        target_kind: 'core_sector',
        target_id: sector.id,
      }, owner),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.allowed, false, 'an uncommitted allow-decision audit must not authorize the connection');
    assert.equal(attempt.result.persistenceFailed, true);
    assert.equal(attempt.result.decision, 'blocked_by_persistence');
    assert.match(attempt.result.reasons.join(' '), /security audit could not be committed/i);
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'CONNECTION_GOVERNANCE_EVALUATED'),
      false,
      'the uncommitted allow-decision audit must not linger in memory',
    );
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.deepEqual(fs.readFileSync(dataFile), beforeDisk);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-99: failed security-incident persistence restores incident and audit state', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, 'security-incident-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'security-incident-backups') });
  const internals = store as unknown as {
    state: {
      security_incidents: Array<{ endpoint: string }>;
      audit_logs: Array<{ event_type: string; resource_type?: string }>;
    };
  };
  const beforeState = structuredClone(internals.state);
  const beforePrimary = fs.readFileSync(dataFile);
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () => store.recordSecurityIncident({
      category: 'permission_bypass_attempt',
      severity: 'warning',
      actor_id: null,
      actor_email: 'synthetic-at99@test.invalid',
      source_ip: '192.0.2.99',
      endpoint: '/synthetic/at-99',
      details: 'Synthetic persistence-failure regression case.',
      action_taken: 'blocked_403',
      trackAnomaly: false,
    }));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.deepEqual(internals.state.security_incidents, beforeState.security_incidents);
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'failed incident commit must retain its persistence diagnostic'
    );
    const auditWithoutFailureDiagnostic = internals.state.audit_logs.filter(
      (entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'
    );
    assert.deepEqual(
      auditWithoutFailureDiagnostic,
      beforeState.audit_logs,
      'failed incident and its success audit must roll back while preserving only the failure diagnostic'
    );
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-9000: failed sign-in audit cannot hitchhike on a later successful write after persistence failure', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'auth-denial-backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string; actor_email?: string }> };
  };
  const beforePrimary = fs.readFileSync(dataFile);
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.authenticateUser('unknown-at113@test.invalid', 'synthetic-invalid-password'),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false, 'unknown-account authentication must remain denied');
    assert.equal(attempt.result.persistenceFailed, true, 'authentication must expose failed denial-audit persistence');
    assert.equal(attempt.result.error, 'Invalid credentials.', 'retain the generic anti-enumeration response');
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'AUTH_FAILED' && entry.actor_email === 'unknown-at113@test.invalid'),
      false,
      'a failed durable denial audit must be removed from mutable in-memory state',
    );
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);

    assert.equal(store.addQuantumExperiment({
      id: 'at-9000-follow-up-experiment',
      created_at: new Date().toISOString(),
    } as never), true);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(
      persisted.audit_logs.some((entry: { event_type: string; actor_email?: string }) =>
        entry.event_type === 'AUTH_FAILED' && entry.actor_email === 'unknown-at113@test.invalid'),
      false,
      'a later unrelated successful commit must not publish the failed denial audit',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-9001: SSRF denial remains enforced and failed denial audit is rolled back', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'gateway-denial-backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string; resource_id?: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const beforePrimary = fs.readFileSync(dataFile);
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.evaluateConnectionRequest({
        direction: 'internal_to_external',
        source_kind: 'core_sector',
        source_id: 'synthetic-sector',
        target_kind: 'external_service',
        target_id: 'synthetic-private-endpoint',
        external_uri: 'http://127.0.0.1/internal',
      }, owner),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.allowed, false, 'SSRF policy must deny regardless of audit persistence');
    assert.equal(attempt.result.decision, 'blocked_by_ssrf_guard');
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'CONNECTION_SSRF_BLOCKED'),
      false,
      'failed durable SSRF denial audit must not linger in memory',
    );
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);

    assert.equal(store.addQuantumExperiment({
      id: 'at-9001-follow-up-experiment',
      created_at: new Date().toISOString(),
    } as never), true);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(
      persisted.audit_logs.some((entry: { event_type: string }) => entry.event_type === 'CONNECTION_SSRF_BLOCKED'),
      false,
      'later independent commits must not publish a failed SSRF denial audit',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-9002: direct-ID export denial remains enforced when its security audit cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'descendant-denial-backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string; resource_id?: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
  const created = store.createDescendant({
    name: 'AT-9002 owner-only export fixture',
    purpose: 'Verify denied direct-ID export audit rollback.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'owner_only',
    permissions: {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    },
    protected_resources: ['owner-private-test-resource'],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const beforePrimary = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.attemptDescendantExport(created.descendant!.id, steward),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false, 'a failed denial audit must never turn a denied export into an allowed export');
    assert.match(attempt.result.error || '', /access denied/i);
    assert.equal(
      internals.state.audit_logs.some((entry) =>
        entry.event_type === 'PROTECTED_EXPORT_BLOCKED' && entry.resource_id === created.descendant!.id
      ),
      false,
      'a denial audit that failed its durable commit must not remain in mutable state',
    );
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);

    assert.equal(store.addQuantumExperiment({
      id: 'at-9002-follow-up-experiment',
      created_at: new Date().toISOString(),
    } as never), true);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(
      persisted.audit_logs.some((entry: { event_type: string; resource_id?: string }) =>
        entry.event_type === 'PROTECTED_EXPORT_BLOCKED' && entry.resource_id === created.descendant!.id
      ),
      false,
      'a later unrelated successful commit must not publish the failed denial audit',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-9003: checkpoint restore refusal stays enforced when its audit cannot be committed', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'checkpoint-denial-backups') });
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string; resource_id?: string }> };
  };
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createDescendant({
    name: 'AT-9003 checkpoint anchor',
    purpose: 'Create a monotonic lineage conflict for refusal testing.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'authorized_loves',
    permissions: {
      allow_fork: true,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    },
    protected_resources: [],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const checkpoint = store.createEcosystemCheckpoint('positive', 'AT-9003 before evolution', owner);
  assert.equal(checkpoint.ok, true);
  const evolved = store.evolveDescendantVersion(created.descendant!.id, {
    new_version: '2.0.0',
    changelog: 'Create a post-checkpoint version conflict.',
  }, owner);
  assert.equal(evolved.ok, true);
  const beforePrimary = fs.readFileSync(dataFile);

  try {
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.restoreEcosystemCheckpoint(checkpoint.checkpoint!.id, owner),
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false, 'checkpoint conflict must remain denied');
    assert.equal(attempt.result.status_code, 409);
    assert.equal(
      internals.state.audit_logs.some((entry) =>
        entry.event_type === 'ECOSYSTEM_CHECKPOINT_RESTORE_REFUSED' &&
        entry.resource_id === checkpoint.checkpoint!.id
      ),
      false,
      'failed durable refusal audit must not linger in memory',
    );
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);

    assert.equal(store.addQuantumExperiment({
      id: 'at-9003-follow-up-experiment',
      created_at: new Date().toISOString(),
    } as never), true);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(
      persisted.audit_logs.some((entry: { event_type: string; resource_id?: string }) =>
        entry.event_type === 'ECOSYSTEM_CHECKPOINT_RESTORE_REFUSED' &&
        entry.resource_id === checkpoint.checkpoint!.id
      ),
      false,
      'later unrelated commits must not publish the failed checkpoint refusal audit',
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-128: failed encrypted restore keeps memory, disk, and audit history consistent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-encrypted-restore-audit-rollback-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string }> };
    stagedEncryptedImports: Map<string, {
      stageId: string;
      backupId: string;
      stagedDir: string;
      stagedFilePath: string;
      payloadSha256: string;
      expiresAtMs: number;
      preview: unknown;
      preserveForRecovery?: boolean;
    }>;
  };
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
  const stagedDir = path.join(root, 'staged-import');
  fs.mkdirSync(stagedDir, { recursive: true });
  const stagedFilePath = path.join(stagedDir, 'payload.json');
  const stagedRaw = fs.readFileSync(dataFile, 'utf8');
  fs.writeFileSync(stagedFilePath, stagedRaw);
  const stageId = 'at-128-staged-restore';
  const backupId = 'at-128-backup';
  internals.stagedEncryptedImports.set(stageId, {
    stageId,
    backupId,
    stagedDir,
    stagedFilePath,
    payloadSha256: crypto.createHash('sha256').update(stagedRaw).digest('hex'),
    expiresAtMs: Date.now() + 60_000,
    preview: {},
  });

  const originalRename = fs.renameSync;
  let primaryRenameCount = 0;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (String(newPath) === dataFile) {
        primaryRenameCount += 1;
        if (!injected && primaryRenameCount === 3) {
          injected = true;
          const error = new Error('Injected encrypted restore candidate failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const result = store.confirmEncryptedBackupRestore({
      stageId,
      confirmPhrase: 'CONFIRM RESTORE LIVE STATE',
      expectedBackupId: backupId,
      owner,
    });

    assert.equal(injected, true, 'the restore-candidate primary write must fail after approval and pre-op audit commits');
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);

    const beforeState = JSON.parse(beforePrimary.toString('utf8')) as Record<string, unknown> & {
      audit_logs: Array<{ event_type: string }>;
    };
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8')) as Record<string, unknown> & {
      audit_logs: Array<{ event_type: string }>;
    };
    const persistedLastGood = JSON.parse(fs.readFileSync(`${dataFile}.last-good`, 'utf8')) as {
      audit_logs: Array<{ event_type: string }>;
    };
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'failed restore must preserve exact primary bytes');
    assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood, 'failed restore must preserve exact last-good bytes');
    assert.deepEqual(persisted, beforeState, 'durable application state must remain exactly at the pre-restore snapshot');
    assert.deepEqual(persistedLastGood, beforeState, 'last-good must remain exactly at the pre-restore snapshot');
    assert.deepEqual(
      internals.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeState.audit_logs,
      'failed restore must roll back uncommitted approval and restore audit entries in memory'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the failed restore persistence diagnostic must remain visible in memory'
    );
    assert.equal(fs.existsSync(stagedDir), true, 'verified rollback must preserve staged recovery bytes');
    assert.equal(internals.stagedEncryptedImports.get(stageId)?.preserveForRecovery, true,
      'verified rollback must retain an in-memory recovery hold');
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-129: encrypted restore aborts before pre-operation backup when approval audit cannot persist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-encrypted-restore-approval-audit-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  const store = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const internals = store as unknown as {
    state: { audit_logs: Array<{ event_type: string }> };
    stagedEncryptedImports: Map<string, {
      stageId: string;
      backupId: string;
      stagedDir: string;
      stagedFilePath: string;
      payloadSha256: string;
      expiresAtMs: number;
      preview: unknown;
      preserveForRecovery?: boolean;
    }>;
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  const beforePrimary = fs.readFileSync(dataFile);
  const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
  const beforeAudit = structuredClone(internals.state.audit_logs);
  const stagedDir = path.join(root, 'staged-import');
  fs.mkdirSync(stagedDir, { recursive: true });
  const stagedFilePath = path.join(stagedDir, 'payload.json');
  const stagedRaw = fs.readFileSync(dataFile, 'utf8');
  fs.writeFileSync(stagedFilePath, stagedRaw);
  const stageId = 'at-129-staged-restore';
  internals.stagedEncryptedImports.set(stageId, {
    stageId,
    backupId: 'at-129-backup',
    stagedDir,
    stagedFilePath,
    payloadSha256: crypto.createHash('sha256').update(stagedRaw).digest('hex'),
    expiresAtMs: Date.now() + 60_000,
    preview: {},
  });
  let backupCalled = false;
  internals.createPreOperationBackup = () => { backupCalled = true; return { id: 'should-not-exist' }; };
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected restore approval audit failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.confirmEncryptedBackupRestore({
      stageId,
      confirmPhrase: 'CONFIRM RESTORE LIVE STATE',
      expectedBackupId: 'at-129-backup',
      owner,
    });
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.match(result.error || '', /approval audit could not be committed/i);
    assert.equal(backupCalled, false, 'pre-restore backup must not run before durable approval audit');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary);
    assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood);
    assert.deepEqual(
      internals.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit
    );
    assert.equal(fs.existsSync(stagedDir), true, 'failed approval persistence must preserve staged recovery bytes');
    assert.equal(internals.stagedEncryptedImports.get(stageId)?.preserveForRecovery, true,
      'failed approval persistence must retain the staged recovery record');
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-132: mandatory pre-restore backup failure preserves staged import for recovery', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-encrypted-restore-prebackup-failure-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(root, 'backups') });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const internals = store as unknown as {
    stagedEncryptedImports: Map<string, { stageId: string; backupId: string; stagedDir: string; stagedFilePath: string; payloadSha256: string; expiresAtMs: number; preview: unknown; preserveForRecovery?: boolean }>;
    createPreOperationBackup: (...args: unknown[]) => unknown;
  };
  const stagedDir = path.join(root, 'staged-import');
  fs.mkdirSync(stagedDir, { recursive: true });
  const stagedFilePath = path.join(stagedDir, 'payload.json');
  const stagedRaw = fs.readFileSync(dataFile, 'utf8');
  fs.writeFileSync(stagedFilePath, stagedRaw);
  const stageId = 'at-132-staged-restore';
  internals.stagedEncryptedImports.set(stageId, {
    stageId, backupId: 'at-132-backup', stagedDir, stagedFilePath,
    payloadSha256: crypto.createHash('sha256').update(stagedRaw).digest('hex'),
    expiresAtMs: Date.now() + 60_000, preview: {},
  });
  internals.createPreOperationBackup = () => null;
  try {
    const result = store.confirmEncryptedBackupRestore({
      stageId, confirmPhrase: 'CONFIRM RESTORE LIVE STATE', expectedBackupId: 'at-132-backup', owner,
    });
    assert.equal(result.ok, false);
    assert.match(result.error || '', /mandatory pre-restore local backup failed/i);
    assert.equal(fs.existsSync(stagedFilePath), true, 'failed pre-restore backup must not delete staged payload');
    assert.equal(internals.stagedEncryptedImports.get(stageId)?.preserveForRecovery, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-133: uncertain rollback preserves staged import and blocks ordinary staged-import pruning', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-encrypted-restore-uncertain-rollback-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(root, 'backups') });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const internals = store as unknown as {
    persistenceBlockedOnCorruption: boolean;
    stagedEncryptedImports: Map<string, { stageId: string; backupId: string; stagedDir: string; stagedFilePath: string; payloadSha256: string; expiresAtMs: number; preview: unknown; preserveForRecovery?: boolean }>;
    pruneExpiredStagedImports: () => void;
  };
  const stagedDir = path.join(root, 'staged-import');
  fs.mkdirSync(stagedDir, { recursive: true });
  const stagedFilePath = path.join(stagedDir, 'payload.json');
  const stagedRaw = fs.readFileSync(dataFile, 'utf8');
  fs.writeFileSync(stagedFilePath, stagedRaw);
  const stageId = 'at-133-staged-restore';
  internals.stagedEncryptedImports.set(stageId, {
    stageId, backupId: 'at-133-backup', stagedDir, stagedFilePath,
    payloadSha256: crypto.createHash('sha256').update(stagedRaw).digest('hex'),
    expiresAtMs: Date.now() + 60_000, preview: {},
  });
  const originalRename = fs.renameSync;
  let primaryRenameCount = 0;
  let injectedFailures = 0;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (String(newPath) === dataFile) {
        primaryRenameCount += 1;
        if (primaryRenameCount >= 3 && primaryRenameCount <= 5) {
          injectedFailures += 1;
          const error = new Error('Injected encrypted restore and rollback failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    const result = store.confirmEncryptedBackupRestore({
      stageId, confirmPhrase: 'CONFIRM RESTORE LIVE STATE', expectedBackupId: 'at-133-backup', owner,
    });
    assert.equal(result.ok, false);
    assert.equal(injectedFailures, 3, 'restore publication, its internal rollback, and the outer exact rollback must fail to model uncertainty');
    assert.equal(internals.persistenceBlockedOnCorruption, true, 'uncertain rollback must fail closed');
    assert.equal(fs.existsSync(stagedFilePath), true, 'uncertain rollback must preserve staged payload');
    assert.equal(internals.stagedEncryptedImports.get(stageId)?.preserveForRecovery, true);
    internals.stagedEncryptedImports.get(stageId)!.expiresAtMs = Date.now() - 1;
    internals.pruneExpiredStagedImports();
    assert.equal(fs.existsSync(stagedFilePath), true, 'expiry pruning must not remove recovery-held evidence');
    assert.equal(internals.stagedEncryptedImports.has(stageId), true);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-134: successful encrypted restore cleans staged payload only after verified publication', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-encrypted-restore-success-cleanup-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(root, 'backups') });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const internals = store as unknown as {
    stagedEncryptedImports: Map<string, { stageId: string; backupId: string; stagedDir: string; stagedFilePath: string; payloadSha256: string; expiresAtMs: number; preview: unknown; preserveForRecovery?: boolean }>;
  };
  const stagedDir = path.join(root, 'staged-import');
  fs.mkdirSync(stagedDir, { recursive: true });
  const stagedFilePath = path.join(stagedDir, 'payload.json');
  const stagedRaw = fs.readFileSync(dataFile, 'utf8');
  fs.writeFileSync(stagedFilePath, stagedRaw);
  const stageId = 'at-134-staged-restore';
  internals.stagedEncryptedImports.set(stageId, {
    stageId, backupId: 'at-134-backup', stagedDir, stagedFilePath,
    payloadSha256: crypto.createHash('sha256').update(stagedRaw).digest('hex'),
    expiresAtMs: Date.now() + 60_000, preview: {},
  });
  try {
    const result = store.confirmEncryptedBackupRestore({
      stageId, confirmPhrase: 'CONFIRM RESTORE LIVE STATE', expectedBackupId: 'at-134-backup', owner,
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(fs.existsSync(stagedDir), false, 'verified successful restore should clean staged directory');
    assert.equal(internals.stagedEncryptedImports.has(stageId), false, 'successful restore should retire stage record');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-130: tampered descendant export remains blocked and reports failed incident persistence', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'backups') });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createDescendant({
    name: 'AT-130 tamper fixture',
    purpose: 'Critical incident persistence result test.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'owner_only',
    permissions: { allow_fork: false, allow_export: true, allow_reverse_engineering: false, allow_commercialization: false, allow_external_share: false },
    protected_resources: [],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const internals = store as unknown as { state: { descendants: Array<{ id: string; name: string }> } };
  internals.state.descendants.find((item) => item.id === created.descendant!.id)!.name += ' tampered';
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () => store.attemptDescendantExport(created.descendant!.id, owner));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.match(attempt.result.error || '', /critical security incident could not be durably recorded/i);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-131: tampered descendant launch remains blocked and reports failed incident persistence', () => {
  const fixture = isolatedBackupState();
  const dataFile = path.join(fixture.root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({ dataFile, backupRoot: path.join(fixture.root, 'backups') });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const created = store.createDescendant({
    name: 'AT-131 tamper fixture',
    purpose: 'Critical incident persistence result test.',
    sector_id: '20000000-0000-4000-8000-000000000004',
    ecosystem_face: 'positive',
    access_policy: 'owner_only',
    permissions: { allow_fork: false, allow_export: false, allow_reverse_engineering: false, allow_commercialization: false, allow_external_share: false },
    protected_resources: [],
    runtime: 'isolated-test-runtime',
    modules: ['CoreIdentity'],
  }, owner);
  assert.equal(created.ok, true);
  const internals = store as unknown as { state: { descendants: Array<{ id: string; name: string }> } };
  internals.state.descendants.find((item) => item.id === created.descendant!.id)!.name += ' tampered';
  try {
    const attempt = withPrimaryRenameFailure(dataFile, () => store.launchDescendantContained(created.descendant!.id, owner));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.match(attempt.result.error || '', /critical security incident could not be durably recorded/i);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-132: backup archive published before manifest failure remains an orphan across retry', () => {
  const fixture = isolatedBackupState();
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath).endsWith('.manifest.json')) {
        injected = true;
        const error = new Error('Injected backup manifest publication failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    assert.throws(() => createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-132 manifest publication interruption',
    }), /Injected backup manifest publication failure/);
    assert.equal(injected, true);
    assert.equal(fs.readdirSync(fixture.backupDir).filter(name => name.endsWith('.json.gz')).length, 1);
    assert.equal(fs.readdirSync(fixture.backupDir).filter(name => name.endsWith('.manifest.json')).length, 0);

    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-132 retry after orphan',
    });
    assert.equal(fs.readdirSync(fixture.backupDir).filter(name => name.endsWith('.json.gz')).length, 2);
    assert.equal(fs.readdirSync(fixture.backupDir).filter(name => name.endsWith('.manifest.json')).length, 1);
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-133: audit chunk published before index failure remains an orphan across retry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-index-fault-'));
  const entries = [{
    id: 'audit-entry-132',
    actor_id: 'owner-1',
    actor_email: 'owner@test.invalid',
    event_type: 'TEST_ARCHIVE_BOUNDARY',
    severity: 'info',
    resource_type: 'test',
    resource_id: null,
    outcome: 'recorded',
    details: 'isolated archive publication boundary test',
    created_at: '2026-12-17T00:00:00.000Z',
  }] as never;
  try {
    let injected = false;
    const first = archiveOverflowAuditEntries(root, entries, undefined, undefined, phase => {
      if (phase === 'after_chunk_published_before_index' && !injected) {
        injected = true;
        throw new Error('Injected audit index publication failure');
      }
    });
    assert.equal(first.ok, false);
    assert.equal(injected, true);
    assert.equal(fs.readdirSync(root).filter(name => /^audit_chunk_.*\.json$/.test(name)).length, 1);
    assert.equal(fs.existsSync(path.join(root, 'audit-index.json')), false);

    const retry = archiveOverflowAuditEntries(root, entries);
    assert.equal(retry.ok, true, retry.error);
    assert.equal(retry.newArchivedCount, 1);
    assert.equal(fs.readdirSync(root).filter(name => /^audit_chunk_.*\.json$/.test(name)).length, 2);
    const index = JSON.parse(fs.readFileSync(path.join(root, 'audit-index.json'), 'utf8'));
    assert.equal(index.total_archived_entries, 1);
    assert.equal(index.chunks.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-134: directory-fsync EBADF after rename is surfaced as commit uncertainty', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-fsync-ebadf-'));
  const target = path.join(root, 'state.json');
  const originalOpen = fs.openSync;
  const originalFsync = fs.fsyncSync;
  let directoryFd: number | null = null;
  let injected = false;
  try {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((file, flags, mode) => {
      const fd = originalOpen(file, flags as never, mode as never);
      if (String(file) === root) directoryFd = fd;
      return fd;
    }) as typeof fs.openSync;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = ((fd) => {
      if (fd === directoryFd && !injected) {
        injected = true;
        const error = new Error('Injected directory fsync EBADF') as NodeJS.ErrnoException;
        error.code = 'EBADF';
        throw error;
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;

    assert.throws(
      () => atomicWriteFile(target, '{"phase":"published"}'),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as NodeJS.ErrnoException).code === 'COMMIT_UNCERTAIN' &&
        (error as Error & { phase?: string }).phase === 'directory-fsync'
    );
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = originalFsync;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-135: a directory close error after successful fsync does not undo the durability barrier', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-close-ebadf-'));
  const target = path.join(root, 'state.json');
  const originalOpen = fs.openSync;
  const originalClose = fs.closeSync;
  let directoryFd: number | null = null;
  let injected = false;
  try {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((file, flags, mode) => {
      const fd = originalOpen(file, flags as never, mode as never);
      if (String(file) === root) directoryFd = fd;
      return fd;
    }) as typeof fs.openSync;
    (fs as unknown as { closeSync: typeof fs.closeSync }).closeSync = ((fd) => {
      if (fd === directoryFd && !injected) {
        injected = true;
        originalClose(fd);
        const error = new Error('Injected directory close EBADF after close') as NodeJS.ErrnoException;
        error.code = 'EBADF';
        throw error;
      }
      return originalClose(fd);
    }) as typeof fs.closeSync;

    const result = atomicWriteFile(target, '{"phase":"published"}');
    assert.equal(result.published, true);
    assert.equal(result.directorySync, 'confirmed');
    assert.deepEqual(result.directoryCloseDiagnostic, {
      name: 'Error',
      message: 'Injected directory close EBADF after close',
      code: 'EBADF',
    });
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    (fs as unknown as { closeSync: typeof fs.closeSync }).closeSync = originalClose;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-136: directory-open EISDIR is commit uncertainty, not an unsupported-fsync result', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-open-eisdir-'));
  const target = path.join(root, 'state.json');
  const originalOpen = fs.openSync;
  let injected = false;
  try {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((file, flags, mode) => {
      if (String(file) === root && !injected) {
        injected = true;
        const error = new Error('Injected directory open EISDIR') as NodeJS.ErrnoException;
        error.code = 'EISDIR';
        throw error;
      }
      return originalOpen(file, flags as never, mode as never);
    }) as typeof fs.openSync;

    assert.throws(
      () => atomicWriteFile(target, '{"phase":"published"}'),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as NodeJS.ErrnoException).code === 'COMMIT_UNCERTAIN' &&
        (error as Error & { phase?: string }).phase === 'directory-open'
    );
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-137: unsupported directory fsync is explicitly classified as uncertain after publication', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-fsync-unsupported-'));
  const target = path.join(root, 'state.json');
  const originalOpen = fs.openSync;
  const originalFsync = fs.fsyncSync;
  let directoryFd: number | null = null;
  let injected = false;
  try {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((file, flags, mode) => {
      const fd = originalOpen(file, flags as never, mode as never);
      if (String(file) === root) directoryFd = fd;
      return fd;
    }) as typeof fs.openSync;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = ((fd) => {
      if (fd === directoryFd && !injected) {
        injected = true;
        const error = new Error('Injected unsupported directory fsync') as NodeJS.ErrnoException;
        error.code = 'EINVAL';
        throw error;
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;

    assert.throws(
      () => atomicWriteFile(target, '{"phase":"published"}'),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as NodeJS.ErrnoException).code === 'COMMIT_UNCERTAIN' &&
        (error as Error & { phase?: string }).phase === 'directory-fsync-unsupported'
    );
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = originalFsync;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-137: backup verification rejects a final-component archive symlink without reading its target', () => {
  const fixture = isolatedBackupState();
  const outsidePath = path.join(fixture.root, 'outside-archive.json.gz');
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-137 no-follow archive verification',
    });
    const archivePath = path.join(fixture.backupDir, manifest.archive_filename);
    fs.copyFileSync(archivePath, outsidePath);
    fs.unlinkSync(archivePath);
    fs.symlinkSync(outsidePath, archivePath);

    const report = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.equal(report.archive_checksum_ok, false);
    assert.ok(report.errors.some((message) => message.includes('Unable to safely open backup archive')));
    assert.equal(fs.lstatSync(archivePath).isSymbolicLink(), true);
    assert.ok(fs.statSync(outsidePath).isFile());
    assert.equal(readVerifiedBackupState(manifest.id, fixture.backupDir, (value): value is unknown => value !== null), null);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-138: backup verification rejects a directory at the canonical archive path', () => {
  const fixture = isolatedBackupState();
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-138 regular-file enforcement',
    });
    const archivePath = path.join(fixture.backupDir, manifest.archive_filename);
    fs.unlinkSync(archivePath);
    fs.mkdirSync(archivePath);

    const report = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.ok(report.errors.some((message) => message.includes('Unable to safely open backup archive')));
    assert.equal(fs.statSync(archivePath).isDirectory(), true);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('AT-139: backup verification detects archive mutation during bounded descriptor read', () => {
  const fixture = isolatedBackupState();
  const originalRead = fs.readSync;
  let injected = false;
  try {
    const manifest = createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: fixture.backupDir,
      reason: 'AT-139 descriptor read stability',
    });
    const archivePath = path.join(fixture.backupDir, manifest.archive_filename);
    (fs as unknown as { readSync: typeof fs.readSync }).readSync = ((fd, buffer, offset, length, position) => {
      if (!injected) {
        injected = true;
        fs.appendFileSync(archivePath, Buffer.from('concurrent-change'));
      }
      return originalRead(fd, buffer, offset, length, position);
    }) as typeof fs.readSync;

    const report = verifyBackupRestorability(manifest.id, fixture.backupDir);
    assert.equal(injected, true);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.ok(report.errors.some((message) => message.includes('changed while being read')));
  } finally {
    (fs as unknown as { readSync: typeof fs.readSync }).readSync = originalRead;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('AT-140: intent-bound atomic publication reconciles matching bytes by stable operation ID', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-reconcile-match-'));
  const target = path.join(root, 'state.json');
  const bytes = Buffer.from('stable logical operation payload');
  const intent = { operationId: 'backup:owner-action:42', expectedSha256: sha256Hex(bytes), expectedBytes: bytes.length };
  try {
    const result = atomicWriteFile(target, bytes, { intent });
    assert.equal(result.operationId, intent.operationId);
    assert.equal(result.expectedSha256, intent.expectedSha256);
    assert.deepEqual(reconcileAtomicWrite(target, intent), {
      outcome: 'MATCHING_PUBLISHED',
      operationId: intent.operationId,
      sha256: intent.expectedSha256,
      bytes: intent.expectedBytes,
      device: fs.statSync(target).dev,
      inode: fs.statSync(target).ino,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-141: reconciliation distinguishes an absent target without retrying or creating it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-reconcile-absent-'));
  const target = path.join(root, 'missing.json');
  const bytes = Buffer.from('not published');
  const intent = { operationId: 'audit-batch:stable-7', expectedSha256: sha256Hex(bytes), expectedBytes: bytes.length };
  try {
    assert.deepEqual(reconcileAtomicWrite(target, intent), { outcome: 'ABSENT', operationId: intent.operationId });
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-142: reconciliation classifies a different regular-file payload as conflicting content', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-reconcile-conflict-'));
  const target = path.join(root, 'state.json');
  const expected = Buffer.from('expected');
  const actual = Buffer.from('unexpected');
  const intent = { operationId: 'checkpoint:stable-9', expectedSha256: sha256Hex(expected), expectedBytes: expected.length };
  try {
    fs.writeFileSync(target, actual);
    assert.deepEqual(reconcileAtomicWrite(target, intent), {
      outcome: 'CONFLICTING_CONTENT',
      operationId: intent.operationId,
      actualSha256: '',
      actualBytes: actual.length,
    });
    assert.deepEqual(fs.readFileSync(target), actual);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-143: reconciliation refuses a final-component symlink and preserves its target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-reconcile-symlink-'));
  const target = path.join(root, 'state.json');
  const outside = path.join(root, 'outside.json');
  const bytes = Buffer.from('expected');
  const intent = { operationId: 'state:stable-10', expectedSha256: sha256Hex(bytes), expectedBytes: bytes.length };
  try {
    fs.writeFileSync(outside, bytes);
    fs.symlinkSync(outside, target);
    const result = reconcileAtomicWrite(target, intent);
    assert.equal(result.outcome, 'NON_REGULAR_OR_UNSAFE');
    assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
    assert.deepEqual(fs.readFileSync(outside), bytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-144: intent validation prevents binding an operation ID to different bytes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-intent-mismatch-'));
  const target = path.join(root, 'state.json');
  const bytes = Buffer.from('actual payload');
  const other = Buffer.from('different payload');
  try {
    assert.throws(() => atomicWriteFile(target, bytes, {
      intent: { operationId: 'state:stable-11', expectedSha256: sha256Hex(other), expectedBytes: other.length },
    }), /intent does not match the exact content bytes/);
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('AT-145: directory-fsync commit uncertainty retains the caller operation intent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-fsync-intent-'));
  const target = path.join(root, 'state.json');
  const bytes = Buffer.from('intent survives uncertain commit');
  const intent = { operationId: 'backup:owner-action:145', expectedSha256: sha256Hex(bytes), expectedBytes: bytes.length };
  const originalOpen = fs.openSync;
  const originalFsync = fs.fsyncSync;
  let directoryFd: number | null = null;
  let injected = false;
  try {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((file, flags, mode) => {
      const fd = originalOpen(file, flags as never, mode as never);
      if (String(file) === root) directoryFd = fd;
      return fd;
    }) as typeof fs.openSync;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = ((fd) => {
      if (fd === directoryFd && !injected) {
        injected = true;
        const error = new Error('Injected directory fsync intent boundary') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;

    assert.throws(
      () => atomicWriteFile(target, bytes, { intent }),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as Error & { intent?: unknown }).intent !== undefined &&
        JSON.stringify((error as Error & { intent?: unknown }).intent) === JSON.stringify(intent)
    );
    assert.equal(injected, true);
    assert.deepEqual(fs.readFileSync(target), bytes);
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = originalFsync;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native backup archive and manifest recover as one shared-coordinator transaction', () => {
  if (!process.env.RE_NATIVE_DIRFD_ADDON) {
    return test.skip('native descriptor addon is required for the shared backup transaction test');
  }
  const fixture = isolatedBackupState();
  const backupDir = path.join(fixture.root, 'native-backup-pair');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);
  const addon = loadNativeReceiptDescriptorAddon();
  const firstDirectory = addon.openTrusted(backupDir);
  try {
    const firstCoordinator = new NativeStoreTransactionCoordinator(firstDirectory, phase => {
      if (phase === 'after_target_published') throw new Error('simulated backup-pair process crash');
    });
    assert.throws(() => createBackupBundle({
      state: fixture.state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir,
      nativeDirectory: firstDirectory,
      nativeTransactions: firstCoordinator,
      reason: 'shared coordinator archive/manifest crash recovery',
    }), /simulated backup-pair process crash/);
  } finally {
    firstDirectory.close();
  }

  const recoveryDirectory = addon.openTrusted(backupDir);
  try {
    const recoveryCoordinator = new NativeStoreTransactionCoordinator(recoveryDirectory);
    recoveryCoordinator.recover();
    const names = recoveryDirectory.list();
    const manifests = names.filter(name => name.endsWith('.manifest.json'));
    const archives = names.filter(name => name.endsWith('.json.gz'));
    assert.equal(manifests.length, 1, 'recovery must publish the matching manifest');
    assert.equal(archives.length, 1, 'the already-published archive remains intact');
    assert.equal(names.includes('re-store-transaction.json'), false, 'recovery removes the durable transaction journal');
    const manifestFile = recoveryDirectory.openRead(manifests[0]);
    let manifest: { id: string; archive_filename: string };
    try {
      manifest = JSON.parse(manifestFile.read(1024 * 1024).toString('utf8')) as { id: string; archive_filename: string };
    } finally {
      manifestFile.close();
    }
    assert.equal(manifest.archive_filename, archives[0]);
    const verification = verifyBackupRestorability(manifest.id, backupDir, recoveryDirectory, recoveryCoordinator);
    assert.equal(verification.valid_and_recoverable, true);
  } finally {
    recoveryDirectory.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('native audit archive chunk and index recover as one coordinator transaction', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-audit-pair-'));
  fs.chmodSync(root, 0o700);
  const addon = loadNativeReceiptDescriptorAddon();
  const firstDirectory = addon.openTrusted(root);
  const entries = [{
    id: 'native-audit-entry-1',
    actor_id: 'owner-1',
    actor_email: 'owner@test.invalid',
    event_type: 'NATIVE_AUDIT_TRANSACTION',
    severity: 'info',
    resource_type: 'test',
    resource_id: null,
    outcome: 'recorded',
    details: 'native archive chunk and index transaction',
    created_at: '2026-12-23T00:00:00.000Z',
  }] as never;
  try {
    const coordinator = new NativeStoreTransactionCoordinator(firstDirectory, phase => {
      if (phase === 'after_target_published') throw new Error('simulated audit pair crash after chunk publication');
    });
    const first = archiveOverflowAuditEntries(root, entries, firstDirectory, coordinator);
    assert.equal(first.ok, false);
    assert.ok(first.error?.includes('simulated audit pair crash'));
    const firstNames = firstDirectory.list();
    const firstChunkCount = firstNames.filter(name => /^audit_chunk_.*\.json$/.test(name)).length;
    const firstIndexExists = firstNames.includes('audit-index.json');
    assert.equal(firstChunkCount + Number(firstIndexExists), 1, 'the deterministic first publication is durable, but the pair is incomplete');
  } finally {
    firstDirectory.close();
  }

  const recoveryDirectory = addon.openTrusted(root);
  try {
    const recoveryCoordinator = new NativeStoreTransactionCoordinator(recoveryDirectory);
    recoveryCoordinator.recover();
    const readback = readArchivedAuditEntries(root, 20, recoveryDirectory);
    assert.deepEqual(readback.errors, []);
    assert.equal(readback.entries.length, 1);
    assert.equal(readback.entries[0].id, 'native-audit-entry-1');
    const summary = readAuditArchiveSummary(root, 0, null, 500, recoveryDirectory);
    assert.equal(summary.archived_entries_total, 1);
    assert.equal(recoveryDirectory.list().includes('re-store-transaction.json'), false);
  } finally {
    recoveryDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});



test('native displaced checkpoint archive and exact manifest recover with bounded decompression', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-displaced-pair-'));
  fs.chmodSync(root, 0o700);
  const addon = loadNativeReceiptDescriptorAddon();
  const firstDirectory = addon.openTrusted(root);
  const params = {
    checkpointId: 'checkpoint-current-lineage-fixture',
    ecosystemFace: 'positive' as const,
    actorEmail: 'owner@test.invalid',
    displacedDescendants: [],
    preservedUcreRecords: [],
    preservedCreationOverrides: {},
    preservedRecoinWallets: [],
    conflictReport: {} as never,
  };
  try {
    const coordinator = new NativeStoreTransactionCoordinator(firstDirectory, phase => {
      if (phase === 'after_target_published') throw new Error('simulated displaced archive pair interruption');
    });
    const first = archiveDisplacedCheckpointRecords(root, {
      ...params,
      nativeDirectory: firstDirectory,
      nativeTransactions: coordinator,
    });
    assert.equal(first.ok, false);
    assert.ok(first.error?.includes('simulated displaced archive pair interruption'));
    assert.equal(firstDirectory.list().filter(name => /^dcp_.*\.json\.gz$/.test(name)).length, 1);
    assert.equal(firstDirectory.list().filter(name => /^dcp_.*\.manifest\.json$/.test(name)).length, 0);
  } finally {
    firstDirectory.close();
  }

  const recoveryDirectory = addon.openTrusted(root);
  try {
    const recoveryCoordinator = new NativeStoreTransactionCoordinator(recoveryDirectory);
    recoveryCoordinator.recover();
    const names = recoveryDirectory.list();
    const archiveName = names.find(name => /^dcp_.*\.json\.gz$/.test(name));
    const manifestName = names.find(name => /^dcp_.*\.manifest\.json$/.test(name));
    assert.ok(archiveName);
    assert.ok(manifestName);
    const archiveBytes = readNativeBackupFile(recoveryDirectory, archiveName!, MAX_BACKUP_COMPRESSED_BYTES);
    const manifestBytes = readNativeBackupFile(recoveryDirectory, manifestName!, 1024 * 1024);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    assert.equal(sha256Hex(archiveBytes), manifest.archive_sha256);
    const payload = JSON.parse(
      zlib.gunzipSync(archiveBytes, { maxOutputLength: MAX_BACKUP_PLAINTEXT_BYTES }).toString('utf8')
    );
    assert.equal(payload.checkpoint_id, params.checkpointId);
    assert.equal(payload.displaced_descendants.length, 0);
    assert.equal(names.includes('re-store-transaction.json'), false);
    assert.deepEqual(manifestBytes, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  } finally {
    recoveryDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native encrypted import staging authenticates metadata and recovers pinned payload in a fresh process', () => {
  const fixture = isolatedBackupState();
  const stagingRoot = path.join(fixture.root, 'native-staging');
  fs.mkdirSync(stagingRoot, { mode: 0o700 });
  const secretName = 'RECURSIVE_EARTH_IMPORT_STAGING_SECRET';
  const previousSecret = process.env[secretName];
  process.env[secretName] = 'test-only-import-stage-authentication-secret-2026';
  const native = loadNativeReceiptDescriptorAddon();
  const root = native.openTrusted(stagingRoot);
  const passphrase = 'test encrypted backup recovery phrase';
  const validateState = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value));
  try {
    const bundle = createEncryptedBackupBundle({ state: fixture.state, passphrase });
    const staged = decryptAndVerifyEncryptedBackupInIsolation({
      bundleInput: bundle,
      passphrase,
      stagingRootDir: stagingRoot,
      stagingDirectoryCapability: root,
      stageExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      validateState,
    });
    assert.equal(staged.ok, true, staged.error);
    assert.ok(staged.stageId);
    assert.ok(staged.stageName);
    assert.ok(staged.stageEntry);
    assert.ok(staged.payloadSha256);
    const pinned = readNativeEncryptedImportStagePayload({
      root,
      stageName: staged.stageName!,
      expectedEntry: staged.stageEntry!,
      expectedSha256: staged.payloadSha256!,
    });
    assert.equal(crypto.createHash('sha256').update(pinned).digest('hex'), staged.payloadSha256);

    const childProgram = `
      import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
      import { recoverNativeEncryptedImportStages } from './server/backupManager.ts';
      const args = JSON.parse(process.argv[1]);
      const root = loadNativeReceiptDescriptorAddon().openTrusted(args.root);
      try {
        const result = recoverNativeEncryptedImportStages({
          root,
          validateState: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
        });
        process.stdout.write(JSON.stringify({
          recovered: result.recovered.map(item => ({
            stageId: item.stageId,
            backupId: item.backupId,
            payloadSha256: item.payloadSha256,
            stateValid: Boolean(item.state && typeof item.state === 'object'),
          })),
          errors: result.errors,
        }));
      } finally { root.close(); }
    `;
    const child = spawnSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '-e', childProgram,
      JSON.stringify({ root: stagingRoot }),
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, [secretName]: process.env[secretName] },
    });
    assert.equal(child.status, 0, child.stderr);
    const recovered = JSON.parse(child.stdout) as {
      recovered: Array<{ stageId: string; backupId: string; payloadSha256: string; stateValid: boolean }>;
      errors: string[];
    };
    assert.deepEqual(recovered.errors, []);
    assert.equal(recovered.recovered.length, 1);
    assert.equal(recovered.recovered[0].stageId, staged.stageId);
    assert.equal(recovered.recovered[0].backupId, bundle.backup_id);
    assert.equal(recovered.recovered[0].payloadSha256, staged.payloadSha256);
    assert.equal(recovered.recovered[0].stateValid, true);

    removeNativeEncryptedImportStage(root, staged.stageName!, staged.stageEntry!);
    assert.equal(root.listEntries().some(entry => entry.name === staged.stageName), false);
  } finally {
    root.close();
    if (previousSecret === undefined) delete process.env[secretName];
    else process.env[secretName] = previousSecret;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('native encrypted import stage metadata tampering fails closed and preserves evidence', () => {
  const fixture = isolatedBackupState();
  const stagingRoot = path.join(fixture.root, 'native-staging-tamper');
  fs.mkdirSync(stagingRoot, { mode: 0o700 });
  const secretName = 'RECURSIVE_EARTH_IMPORT_STAGING_SECRET';
  const previousSecret = process.env[secretName];
  process.env[secretName] = 'test-only-import-stage-authentication-secret-2026';
  const native = loadNativeReceiptDescriptorAddon();
  const root = native.openTrusted(stagingRoot);
  const passphrase = 'test encrypted backup recovery phrase';
  const validateState = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value));
  try {
    const bundle = createEncryptedBackupBundle({ state: fixture.state, passphrase });
    const staged = decryptAndVerifyEncryptedBackupInIsolation({
      bundleInput: bundle,
      passphrase,
      stagingRootDir: stagingRoot,
      stagingDirectoryCapability: root,
      validateState,
    });
    assert.equal(staged.ok, true, staged.error);
    const metadataPath = path.join(stagingRoot, staged.stageName!, '.staging-meta.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;
    metadata.backup_id = 'tampered-backup-id';
    fs.writeFileSync(metadataPath, JSON.stringify(metadata));
    const result = recoverNativeEncryptedImportStages({ root, validateState });
    assert.equal(result.recovered.length, 0);
    assert.equal(result.errors.length, 1);
    assert.equal(root.listEntries().some(entry => entry.name === staged.stageName), true,
      'unauthenticated evidence is preserved rather than recursively deleted');
  } finally {
    root.close();
    if (previousSecret === undefined) delete process.env[secretName];
    else process.env[secretName] = previousSecret;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('native audit archive read-modify-write uses one snapshot image and rejects a concurrent index writer by CAS', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-archive-snapshot-cas-'));
  const auditRoot = path.join(root, 'audit');
  fs.mkdirSync(auditRoot, { mode: 0o700 });
  const addon = loadNativeReceiptDescriptorAddon();
  const storeDirectory = addon.openTrusted(root);
  const auditDirectory = storeDirectory.openChild('audit');
  const writer = new NativeStoreTransactionCoordinator(auditDirectory, undefined, storeDirectory);
  const competitor = new NativeStoreTransactionCoordinator(auditDirectory, undefined, storeDirectory);
  let snapshotCalls = 0;
  let injected = false;
  const originalSnapshot = writer.runWithConsistentReadSnapshot.bind(writer);
  const originalCommit = writer.commit.bind(writer);
  (writer as any).runWithConsistentReadSnapshot = <T>(read: () => T): T => {
    snapshotCalls += 1;
    return originalSnapshot(read);
  };
  (writer as any).commit = (entries: Parameters<typeof writer.commit>[0], preconditions?: Parameters<typeof writer.commit>[1]) => {
    if (!injected) {
      injected = true;
      const competing = archiveOverflowAuditEntries(auditRoot, [{
        id: 'concurrent-audit-entry',
        created_at: new Date().toISOString(),
        actor_id: null,
        actor_email: 'owner@test.invalid',
        event_type: 'BACKUP_CREATED',
        severity: 'info',
        resource_type: 'backup',
        resource_id: 'concurrent',
        outcome: 'allowed',
        details: 'Concurrent writer wins the index CAS.',
      } as never], auditDirectory, competitor);
      assert.equal(competing.ok, true, competing.error);
    }
    return originalCommit(entries, preconditions);
  };
  try {
    const result = archiveOverflowAuditEntries(auditRoot, [{
      id: 'stale-audit-entry',
      created_at: new Date().toISOString(),
      actor_id: null,
      actor_email: 'owner@test.invalid',
      event_type: 'BACKUP_CREATED',
      severity: 'info',
      resource_type: 'backup',
      resource_id: 'stale',
      outcome: 'allowed',
      details: 'Must not overwrite the concurrent index.',
    } as never], auditDirectory, writer);
    assert.equal(injected, true);
    assert.equal(result.ok, false, 'stale index CAS must fail closed rather than drop the concurrent chunk');
    assert.equal(snapshotCalls, 1, 'the complete existing index and deduplication read uses one snapshot');
    const index = JSON.parse(fs.readFileSync(path.join(auditRoot, 'audit-index.json'), 'utf8')) as {
      chunks: Array<{ chunk_id: string; entry_count: number }>;
    };
    assert.equal(index.chunks.length, 1);
    assert.equal(index.chunks[0].entry_count, 1);
    const chunkFiles = auditDirectory.list().filter(name => name.startsWith('audit_chunk_'));
    assert.equal(chunkFiles.length, 1, 'the stale writer publishes no orphan chunk after CAS conflict');
    const chunk = JSON.parse(fs.readFileSync(path.join(auditRoot, chunkFiles[0]), 'utf8')) as {
      entries: Array<{ id: string }>;
    };
    assert.deepEqual(chunk.entries.map(entry => entry.id), ['concurrent-audit-entry']);
  } finally {
    auditDirectory.close();
    storeDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('exported backup, quarantine and audit readers enter the shared snapshot fence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-reader-helper-fences-'));
  const backupDir = path.join(root, 'backups');
  const quarantineDir = path.join(root, 'quarantine');
  const auditDir = path.join(root, 'audit');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(quarantineDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });
  let calls = 0;
  const coordinator = {
    runWithConsistentReadSnapshot<T>(read: () => T): T {
      calls += 1;
      return read();
    },
  } as unknown as NativeStoreTransactionCoordinator;
  try {
    assert.deepEqual(listBackupManifests(backupDir, undefined, coordinator), []);
    assert.deepEqual(listQuarantinedFiles(quarantineDir, undefined, coordinator), []);
    assert.equal(readAuditArchiveSummary(auditDir, 0, null, 500, undefined, coordinator).archived_chunks_count, 0);
    assert.deepEqual(readArchivedAuditEntries(auditDir, 20, undefined, coordinator), { entries: [], errors: [] });
    assert.equal(calls, 4, 'each exported reader must establish its own shared snapshot when called directly');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('last-good startup recovery reads through the shared backup snapshot fence', () => {
  const fixture = isolatedBackupState();
  const lastGoodFile = path.join(fixture.root, 'recursive-earth-state.last-good.json');
  fs.writeFileSync(lastGoodFile, JSON.stringify(fixture.state));
  let calls = 0;
  const coordinator = {
    runWithConsistentReadSnapshot<T>(read: () => T): T {
      calls += 1;
      return read();
    },
  } as unknown as NativeStoreTransactionCoordinator;
  try {
    const recovered = recoverStateFromBackups({
      lastGoodFile,
      backupDir: fixture.backupDir,
      validateState: (value): value is Record<string, unknown> =>
        Boolean(value && typeof value === 'object' && !Array.isArray(value)),
      nativeBackupTransactions: coordinator,
    });
    assert.equal(recovered?.source, 'last_good');
    assert.deepEqual(recovered?.recoveredState, fixture.state);
    assert.equal(calls, 1, 'last-good existence and bytes are observed under one shared snapshot');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('cross-process backup snapshot reader blocks a global audit-domain writer until release', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-cross-process-backup-reader-'));
  const backupDir = path.join(root, 'backups');
  const auditDir = path.join(root, 'audit');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  fs.mkdirSync(auditDir, { mode: 0o700 });
  const readyPath = path.join(root, 'reader-ready');
  const donePath = path.join(root, 'writer-done');
  const childProgram = `
    import fs from 'node:fs';
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const args = JSON.parse(process.argv[1]);
    const root = loadNativeReceiptDescriptorAddon().openTrusted(args.root);
    const participant = root.openChild(args.domain);
    const coordinator = new NativeStoreTransactionCoordinator(participant, undefined, root);
    try {
      if (args.mode === 'reader') {
        coordinator.runWithConsistentReadSnapshot(() => {
          fs.writeFileSync(args.ready, 'ready');
          const release = Buffer.alloc(1);
          fs.readSync(0, release, 0, 1, null);
        });
      } else {
        coordinator.commit([{
          name: 'writer-marker.json',
          bytes: Buffer.from('writer'),
          expectedCurrentSha256: null,
        }]);
        fs.writeFileSync(args.done, 'done');
      }
    } finally {
      participant.close();
      root.close();
    }
  `;
  const startChild = (args: Record<string, string>, stdio: ('pipe' | 'ignore')[]) =>
    spawn(process.execPath, [
      '--import', 'tsx', '--input-type=module', '-e', childProgram, JSON.stringify(args),
    ], { cwd: process.cwd(), stdio });
  const reader = startChild(
    { mode: 'reader', root, domain: 'backups', ready: readyPath, done: donePath },
    ['pipe', 'ignore', 'pipe'],
  );
  const readerExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    reader.once('exit', (code, signal) => resolve({ code, signal }));
    reader.once('error', reject);
  });
  const waitForFile = async (file: string, child: ReturnType<typeof spawn>): Promise<void> => {
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(file)) {
      if (child.exitCode !== null) throw new Error(`child exited before ${file} appeared: ${child.exitCode}`);
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    await waitForFile(readyPath, reader);
    const writer = startChild(
      { mode: 'writer', root, domain: 'audit', ready: readyPath, done: donePath },
      ['ignore', 'ignore', 'pipe'],
    );
    const writerExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      writer.once('exit', (code, signal) => resolve({ code, signal }));
      writer.once('error', reject);
    });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(fs.existsSync(donePath), false,
      'the other process must not commit while a backup-domain consistent snapshot owns the global fence');
    assert.ok(reader.stdin, 'reader child must expose its release pipe');
    reader.stdin.write(Buffer.from('x'));
    await waitForFile(donePath, writer);
    const [readerResult, writerResult] = await Promise.all([readerExit, writerExit]);
    assert.equal(readerResult.code, 0, `reader child exited unexpectedly: ${JSON.stringify(readerResult)}`);
    assert.equal(writerResult.code, 0, `writer child exited unexpectedly: ${JSON.stringify(writerResult)}`);
    assert.equal(fs.readFileSync(path.join(auditDir, 'writer-marker.json'), 'utf8'), 'writer');
  } finally {
    if (reader.exitCode === null) reader.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native encrypted import stage key rotation fails closed and preserves authenticated evidence', () => {
  const fixture = isolatedBackupState();
  const stagingRoot = path.join(fixture.root, 'native-staging-key-rotation');
  fs.mkdirSync(stagingRoot, { mode: 0o700 });
  const secretName = 'RECURSIVE_EARTH_IMPORT_STAGING_SECRET';
  const previousSecret = process.env[secretName];
  process.env[secretName] = 'test-only-import-stage-authentication-secret-original';
  const root = loadNativeReceiptDescriptorAddon().openTrusted(stagingRoot);
  const validateState = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value));
  try {
    const bundle = createEncryptedBackupBundle({
      state: fixture.state,
      passphrase: 'test encrypted backup recovery phrase',
    });
    const staged = decryptAndVerifyEncryptedBackupInIsolation({
      bundleInput: bundle,
      passphrase: 'test encrypted backup recovery phrase',
      stagingRootDir: stagingRoot,
      stagingDirectoryCapability: root,
      validateState,
    });
    assert.equal(staged.ok, true, staged.error);
    assert.ok(staged.stageName);

    process.env[secretName] = 'test-only-import-stage-authentication-secret-rotated';
    const recovered = recoverNativeEncryptedImportStages({ root, validateState });
    assert.equal(recovered.recovered.length, 0, 'rotated key must not authenticate metadata signed by the previous key');
    assert.ok(recovered.errors.some(error => /authentication_failed/.test(error)));
    assert.equal(root.listEntries().some(entry => entry.name === staged.stageName), true,
      'key rotation ambiguity preserves staged payload and metadata for Owner recovery');
  } finally {
    root.close();
    if (previousSecret === undefined) delete process.env[secretName];
    else process.env[secretName] = previousSecret;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('native encrypted import stage rejects copied staging root with a different directory identity', () => {
  const fixture = isolatedBackupState();
  const stagingRoot = path.join(fixture.root, 'native-staging-original-root');
  const replacementRoot = path.join(fixture.root, 'native-staging-replacement-root');
  fs.mkdirSync(stagingRoot, { mode: 0o700 });
  fs.mkdirSync(replacementRoot, { mode: 0o700 });
  const secretName = 'RECURSIVE_EARTH_IMPORT_STAGING_SECRET';
  const previousSecret = process.env[secretName];
  process.env[secretName] = 'test-only-import-stage-authentication-secret-directory-identity';
  const addon = loadNativeReceiptDescriptorAddon();
  const root = addon.openTrusted(stagingRoot);
  const validateState = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value));
  let replacement: ReturnType<typeof addon.openTrusted> | undefined;
  try {
    const bundle = createEncryptedBackupBundle({
      state: fixture.state,
      passphrase: 'test encrypted backup recovery phrase',
    });
    const staged = decryptAndVerifyEncryptedBackupInIsolation({
      bundleInput: bundle,
      passphrase: 'test encrypted backup recovery phrase',
      stagingRootDir: stagingRoot,
      stagingDirectoryCapability: root,
      validateState,
    });
    assert.equal(staged.ok, true, staged.error);
    assert.ok(staged.stageName);

    fs.cpSync(
      path.join(stagingRoot, staged.stageName),
      path.join(replacementRoot, staged.stageName),
      { recursive: true, errorOnExist: true },
    );
    replacement = addon.openTrusted(replacementRoot);
    const recovered = recoverNativeEncryptedImportStages({ root: replacement, validateState });
    assert.equal(recovered.recovered.length, 0,
      'copied stage must not be accepted under a different retained parent-directory identity');
    assert.ok(recovered.errors.some(error => /directory_identity_changed/.test(error)), recovered.errors.join(' | '));
    assert.equal(replacement.listEntries().some(entry => entry.name === staged.stageName), true,
      'replacement-root evidence remains preserved for investigation');
  } finally {
    replacement?.close();
    root.close();
    if (previousSecret === undefined) delete process.env[secretName];
    else process.env[secretName] = previousSecret;
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
