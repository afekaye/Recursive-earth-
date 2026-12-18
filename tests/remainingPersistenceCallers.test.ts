import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store.ts';
import { enqueueReceiptOutboxEntry } from '../server/receiptArchive/receiptOutbox.ts';
import { requiresOfflineMutationReview, validateOfflineMutationAcknowledgements } from '../src/lib/offlineSync.ts';
import type {
  OfflineMutation,
  AfekayeSession,
  QuantumExperimentRecord,
  ReverseEngineeringCase,
  UserPermissions,
} from '../src/types/recursiveEarth.ts';

test('unauthorized offline mutation acknowledgements require manual review rather than automatic retry', () => {
  assert.equal(requiresOfflineMutationReview('rejected_unauthorized'), true);
  assert.equal(requiresOfflineMutationReview('conflict_review'), true);
  assert.equal(requiresOfflineMutationReview('error'), false);
  assert.equal(requiresOfflineMutationReview('applied'), false);
  assert.equal(requiresOfflineMutationReview('already_applied_idempotent'), false);
});

test('offline reconciliation acknowledgements must match every queued mutation exactly once', () => {
  const mutation = (id: string, transactionId: string): OfflineMutation => ({
    id,
    actor_id: 'owner-test',
    transaction_id: transactionId,
    base_revision: 1,
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: id },
    created_at: new Date(0).toISOString(),
    label: id,
  });
  const queued = [mutation('ack-1', 'tx-ack-1'), mutation('ack-2', 'tx-ack-2')];
  const valid = [
    { id: 'ack-1', transaction_id: 'tx-ack-1', status: 'applied', message: 'created' },
    { id: 'ack-2', transaction_id: 'tx-ack-2', status: 'conflict_review', message: 'review required' },
  ];

  assert.equal(validateOfflineMutationAcknowledgements(queued, valid).valid, true);
  assert.equal(validateOfflineMutationAcknowledgements(queued, valid.slice(0, 1)).valid, false);
  assert.equal(
    validateOfflineMutationAcknowledgements(queued, [valid[0], valid[0]]).valid,
    false,
    'duplicate IDs must not acknowledge two queue entries'
  );
  assert.equal(
    validateOfflineMutationAcknowledgements(queued, [
      valid[0],
      { ...valid[1], transaction_id: 'wrong-transaction' },
    ]).valid,
    false,
    'transaction identity must match before queue deletion'
  );
  assert.equal(
    validateOfflineMutationAcknowledgements(queued, [
      valid[0],
      { ...valid[1], id: 'unexpected-id' },
    ]).valid,
    false,
    'unexpected IDs must not acknowledge submitted queue entries'
  );
  assert.equal(
    validateOfflineMutationAcknowledgements(queued, [
      valid[0],
      { id: 'ack-2', transaction_id: 'tx-ack-2', status: 'applied' },
    ]).valid,
    false,
    'incomplete acknowledgements must preserve the entire batch'
  );
  const collidingQueue = [mutation('ack-collision-a', 'tx-collision'), mutation('ack-collision-b', 'tx-collision')];
  assert.equal(
    validateOfflineMutationAcknowledgements(collidingQueue, [
      { id: 'ack-collision-a', transaction_id: 'tx-collision', status: 'applied', message: 'applied' },
      { id: 'ack-collision-b', transaction_id: 'tx-collision', status: 'already_applied_idempotent', message: 'replayed' },
    ]).valid,
    false,
    'distinct queue entries must not share a transaction ID or be silently cleared as idempotent'
  );
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-remaining-persistence-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(root, 'backups'),
  });
  return { root, dataFile, store };
}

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

function withDirectoryFsyncFailure<T>(
  targetDirectory: string,
  failOnDirectorySync: number | readonly number[],
  action: () => T
): { result: T; injected: boolean; directorySyncCount: number } {
  const originalFsync = fs.fsyncSync;
  const expectedDirectory = fs.statSync(targetDirectory);
  let injected = false;
  const injectedDirectorySyncs = new Set<number>();
  let directorySyncCount = 0;
  try {
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = ((fd: number) => {
      const stat = fs.fstatSync(fd);
      if (stat.isDirectory() && stat.dev === expectedDirectory.dev && stat.ino === expectedDirectory.ino) {
        directorySyncCount += 1;
        const shouldFail = typeof failOnDirectorySync === 'number'
          ? directorySyncCount === failOnDirectorySync
          : failOnDirectorySync.includes(directorySyncCount);
        if (shouldFail && !injectedDirectorySyncs.has(directorySyncCount)) {
          injected = true;
          injectedDirectorySyncs.add(directorySyncCount);
          const error = new Error('Injected post-rename directory fsync failure') as NodeJS.ErrnoException;
          error.code = 'EBADF';
          throw error;
        }
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;
    return { result: action(), injected, directorySyncCount };
  } finally {
    (fs as unknown as { fsyncSync: typeof fs.fsyncSync }).fsyncSync = originalFsync;
  }
}

function assertFailedRecordCommit(
  dataFile: string,
  beforeDisk: Buffer,
  state: Record<string, unknown>,
  collection: string,
  recordId: string
) {
  const records = state[collection] as Array<{ id: string }>;
  assert.equal(records.some((item) => item.id === recordId), false, 'failed record must not remain in memory');
  assert.ok(
    (state.audit_logs as Array<{ event_type: string }>).some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
    'failure diagnostic must remain visible'
  );
  assert.deepEqual(fs.readFileSync(dataFile), beforeDisk, 'failed commit must preserve the exact prior primary bytes');
}

test('AT-113: quantum experiment insertion rolls back and reports false when primary persistence fails', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const experiment = {
      id: 'at-113-quantum',
      title: 'Isolated persistence fixture',
      paradigm: 'quantum_simulation',
      hardware_verified: false,
      qubit_count: 1,
      shots: 1,
      seed: 1,
      error_mitigation: 'none',
      gates: [],
      result_summary: {},
      reproducibility_hash: 'test-hash',
      created_by: 'synthetic-test',
      created_at: new Date(0).toISOString(),
    } as unknown as QuantumExperimentRecord;
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.addQuantumExperiment(experiment));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result, false);
    assertFailedRecordCommit(f.dataFile, beforeDisk, internals.state, 'quantum_experiments', experiment.id);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-114: reverse-engineering case insertion rolls back and reports false when primary persistence fails', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const reCase = {
      id: 'at-114-re-case',
      title: 'Isolated persistence fixture',
      analysis_type: 'architecture',
      authorization_scope: 'owner_authorized',
      authorization_reference: 'synthetic-test-authorization',
      owner_verified: true,
      created_by: 'synthetic-test',
      created_by_name: 'Synthetic Test',
      target_descendant_id: null,
      input_summary: 'Synthetic test only',
      decomposition_report: {},
      status: 'completed',
      created_at: new Date(0).toISOString(),
    } as unknown as ReverseEngineeringCase;
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.addReverseEngineeringCase(reCase));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result, false);
    assertFailedRecordCommit(f.dataFile, beforeDisk, internals.state, 'reverse_engineering_cases', reCase.id);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-115: AFEKAYE session insertion rolls back and reports false when primary persistence fails', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const session = {
      id: 'at-115-afekaye-session',
      query: 'Synthetic test only',
      sector_focus: 'persistence',
      structured_analysis: {},
      created_at: new Date(0).toISOString(),
    } as unknown as AfekayeSession;
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.addAfekayeSession(session));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result, false);
    assertFailedRecordCommit(f.dataFile, beforeDisk, internals.state, 'afekaye_sessions', session.id);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-116: Owner user provisioning reports persistence failure and rolls back user and wallet state', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeUsers = (internals.state.users as Array<{ id: string }>).length;
    const beforeWallets = (internals.state.recoin_wallets as unknown[]).length;
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.createLoveUser({
      email: 'at-116@example.invalid',
      display_name: 'AT-116 synthetic',
      role: 'love',
      clearance_tier: 1,
      password: 'synthetic-test-password',
      permissions: {} as UserPermissions,
      actor: owner,
    }));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.equal((internals.state.users as Array<{ id: string }>).length, beforeUsers);
    assert.equal((internals.state.users as Array<{ email: string }>).some((user) => user.email === 'at-116@example.invalid'), false);
    assert.equal((internals.state.recoin_wallets as unknown[]).length, beforeWallets);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-117: Owner user governance reports persistence failure and restores prior permissions', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const created = f.store.createLoveUser({
      email: 'at-117@example.invalid',
      display_name: 'AT-117 synthetic',
      role: 'love',
      clearance_tier: 1,
      password: 'synthetic-test-password',
      permissions: {} as UserPermissions,
      actor: owner,
    });
    assert.equal(created.ok, true);
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeUser = structuredClone(
      (internals.state.users as Array<{ id: string }>).find((user) => user.id === created.user!.id)
    );
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.updateUserGovernance(
      created.user!.id,
      { permissions: { can_use_will: true } },
      owner
    ));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    const afterUser = (internals.state.users as Array<{ id: string }>).find((user) => user.id === created.user!.id);
    assert.deepEqual(afterUser, beforeUser);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-118: ecosystem checkpoint reports persistence failure and removes uncommitted checkpoint', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeCount = ((internals.state.ecosystem_checkpoints as unknown[]) || []).length;
    const attempt = withPrimaryRenameFailure(f.dataFile, () =>
      f.store.createEcosystemCheckpoint('positive', 'AT-118 synthetic', owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.equal(((internals.state.ecosystem_checkpoints as unknown[]) || []).length, beforeCount);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-119: desktop preference update throws and restores prior state on local persistence failure', () => {
  const f = fixture();
  try {
    const user = f.store.listUsersForOwner().find((entry) => entry.role === 'owner')!;
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforePreferences = structuredClone(internals.state.desktop_preferences || {});
    let injected = false;
    const originalRename = fs.renameSync;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
        if (!injected && String(newPath) === f.dataFile) {
          injected = true;
          const error = new Error('Injected desktop preference persistence failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
        return originalRename(oldPath, newPath);
      }) as typeof fs.renameSync;
      assert.throws(
        () => f.store.updateDesktopPreferences(user.id, { theme: 'afekaye-amber' }),
        /Injected desktop preference persistence failure/
      );
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
    assert.equal(injected, true);
    assert.deepEqual(internals.state.desktop_preferences || {}, beforePreferences);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-120: BALANCE evaluation rolls back report and reward state when durable commit fails', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeReports = ((internals.state.balance_reports as unknown[]) || []).length;
    const beforeWallets = structuredClone(internals.state.recoin_wallets || []);
    let injected = false;
    let caught: unknown;
    const originalRename = fs.renameSync;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
        if (!injected && String(newPath) === f.dataFile) {
          injected = true;
          const error = new Error('Injected BALANCE persistence failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
        return originalRename(oldPath, newPath);
      }) as typeof fs.renameSync;
      try {
        f.store.createBalanceComparison(
          { title: 'AT-120 synthetic', topic: 'Persistence rollback', evaluation_scope: 'individual' },
          owner
        );
      } catch (error) {
        caught = error;
      }
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
    assert.equal(injected, true);
    assert.equal(Boolean((caught as { persistenceFailed?: boolean } | undefined)?.persistenceFailed), true);
    assert.equal(((internals.state.balance_reports as unknown[]) || []).length, beforeReports);
    assert.deepEqual(internals.state.recoin_wallets || [], beforeWallets);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-121: RECOIN transfer reports persistence conflict and rolls back both wallets and ledger', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    f.store.updateRecoinPolicy({ enabled: true }, owner);
    const seed = f.store.awardVerifiedRecoin({
      recipient: owner,
      amount: 40,
      reason: 'AT-121 verified synthetic seed',
      verified_source_type: 'test',
      verified_source_id: 'at-121-seed',
      dedupeKey: 'at-121-seed',
    });
    assert.equal(seed.awardedAmount, 40);
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeWallets = structuredClone(internals.state.recoin_wallets || []);
    const beforeLedger = structuredClone(internals.state.recoin_ledger || []);
    const attempt = withPrimaryRenameFailure(f.dataFile, () =>
      f.store.transferRecoin({ to_wallet_id: 'wallet-treasury', amount: 10, note: 'AT-121 synthetic' }, owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.deepEqual(internals.state.recoin_wallets || [], beforeWallets);
    assert.deepEqual(internals.state.recoin_ledger || [], beforeLedger);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-122: corruption-blocked offline reconciliation explicitly classifies persistence failure', () => {
  const f = fixture();
  try {
    const actor = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as { persistenceBlockedOnCorruption: boolean };
    internals.persistenceBlockedOnCorruption = true;
    const out = f.store.reconcileOfflineMutations([{
      id: 'at-122-blocked',
      actor_id: actor.id,
      transaction_id: 'at-122-blocked',
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: f.store.getCurrentDescendantSyncRevision(),
      payload: { name: 'AT-122 synthetic' },
      created_at: new Date(0).toISOString(),
      label: 'AT-122 synthetic',
    }], actor);
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].status, 'error');
    assert.equal(out.results[0].persistence_failed, true);
    assert.match(out.results[0].message, /persistence is blocked pending corruption recovery/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});



test('AT-123: WILL session insertion returns failure and restores the session list on local commit failure', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeSessions = structuredClone(internals.state.will_sessions || []);
    const session = {
      id: 'at-123-will-session',
      user_id: 'synthetic-test-user',
      user_email: 'at-123@example.invalid',
      query: 'Synthetic persistence failure fixture',
      context_scope: 'isolated test only',
      response_summary: 'No production or external action.',
      guidance_steps: ['synthetic step'],
      safety_boundaries_applied: ['no external side effects'],
      created_at: new Date(0).toISOString(),
    };
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.addWillSession(session));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result, false);
    assert.deepEqual(internals.state.will_sessions || [], beforeSessions);
    assert.ok(
      (internals.state.audit_logs as Array<{ event_type: string }>).some(
        (entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'
      ),
      'failed durable write must leave its diagnostic visible'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-124: SSRF guard remains fail-closed when its security audit cannot be durably committed', () => {
  const f = fixture();
  try {
    const actor = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeAudit = structuredClone(internals.state.audit_logs || []);
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.evaluateConnectionRequest({
      direction: 'internal_to_external',
      source_kind: 'core_sector',
      source_id: 'synthetic-source-sector',
      target_kind: 'external_service',
      target_id: 'at-124-private-target',
      external_uri: 'http://127.0.0.1/admin',
    }, actor));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.allowed, false);
    assert.equal(attempt.result.decision, 'blocked_by_ssrf_guard');
    assert.equal(attempt.result.persistenceFailed, true, 'SSRF denial must report failed durable audit persistence');
    assert.match(attempt.result.reasons.join(' '), /private-network SSRF boundary/);
    const afterAudit = (internals.state.audit_logs || []) as Array<{ event_type: string }>;
    assert.deepEqual(
      afterAudit.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit
    );
    assert.ok(
      afterAudit.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'failed audit commit must retain the persistence failure diagnostic'
    );
    assert.equal(afterAudit.some((entry) => entry.event_type === 'CONNECTION_SSRF_BLOCKED'), false);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-125: external-integration policy denial remains fail-closed when its audit cannot be committed', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const actor = {
      ...owner,
      id: 'at-125-synthetic-love',
      email: 'at-125@example.invalid',
      role: 'love' as const,
      permissions: { ...owner.permissions, can_share_external: true },
    };
    const internals = f.store as unknown as { state: { policies: { allow_external_integrations: boolean }; audit_logs: Array<{ event_type: string }> } };
    internals.state.policies.allow_external_integrations = false;
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeAudit = structuredClone(internals.state.audit_logs);
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.evaluateConnectionRequest({
      direction: 'internal_to_external',
      source_kind: 'core_sector',
      source_id: '20000000-0000-4000-8000-000000000002',
      target_kind: 'external_service',
      target_id: 'at-125-external-target',
      external_uri: 'https://example.invalid/service',
    }, actor));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.allowed, false);
    assert.equal(attempt.result.decision, 'blocked_by_owner_policy');
    assert.equal(attempt.result.persistenceFailed, true, 'Owner-policy denial must report failed durable audit persistence');
    const afterAudit = internals.state.audit_logs;
    assert.deepEqual(afterAudit.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'), beforeAudit);
    assert.ok(afterAudit.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.equal(afterAudit.some((entry) => entry.event_type === 'CONNECTION_GOVERNANCE_DENIED'), false);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-126: external-sharing permission denial remains fail-closed when its audit cannot be committed', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const actor = {
      ...owner,
      id: 'at-126-synthetic-love',
      email: 'at-126@example.invalid',
      role: 'love' as const,
      permissions: { ...owner.permissions, can_share_external: false },
    };
    const internals = f.store as unknown as { state: { policies: { allow_external_integrations: boolean }; audit_logs: Array<{ event_type: string }> } };
    internals.state.policies.allow_external_integrations = true;
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeAudit = structuredClone(internals.state.audit_logs);
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.evaluateConnectionRequest({
      direction: 'internal_to_external',
      source_kind: 'core_sector',
      source_id: '20000000-0000-4000-8000-000000000002',
      target_kind: 'external_service',
      target_id: 'at-126-external-target',
      external_uri: 'https://example.invalid/service',
    }, actor));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.allowed, false);
    assert.equal(attempt.result.decision, 'blocked_by_user_permission');
    assert.equal(attempt.result.persistenceFailed, true, 'permission denial must report failed durable audit persistence');
    const afterAudit = internals.state.audit_logs;
    assert.deepEqual(afterAudit.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'), beforeAudit);
    assert.ok(afterAudit.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
    assert.equal(afterAudit.some((entry) => entry.event_type === 'CONNECTION_GOVERNANCE_DENIED'), false);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-127: failed session revocation preserves active session state and recovery files', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as {
      state: {
        revoked_session_ids: string[];
        audit_logs: Array<{ event_type: string }>;
      };
    };
    const sid = 'at-127-session-revocation';
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.revokeSession(sid));

    assert.equal(attempt.injected, true, 'the primary persistence failure must be injected');
    assert.equal(attempt.result, false, 'revocation must report that it was not committed');
    assert.equal(f.store.isSessionRevoked(sid), false, 'a failed revocation must not revoke the session in memory');
    assert.equal(internals.state.revoked_session_ids.includes(sid), false);
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the persistence failure diagnostic must remain visible'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(
      fs.readFileSync(`${f.dataFile}.last-good`),
      beforeLastGood,
      'last-good state must remain byte-for-byte unchanged'
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-129: failed IP-exception revocation reports persistence conflict and restores the exception', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const target = f.store.listUsersForOwner().find((user) => user.role === 'steward')!;
    assert.ok(owner && target, 'seeded Owner and Steward fixtures must exist');
    const granted = f.store.grantIpException({
      user_id: target.id,
      scope: 'descendant_manifest',
      justification: 'AT-129 isolated persistence test',
      hours_valid: 1,
    }, owner);
    assert.equal(granted.ok, true);
    assert.ok(granted.exception);

    const internals = f.store as unknown as {
      state: {
        ip_exceptions: Array<{ id: string; revoked: boolean }>;
        audit_logs: Array<{ event_type: string }>;
      };
    };
    const exceptionId = granted.exception.id;
    const beforeException = structuredClone(internals.state.ip_exceptions.find((item) => item.id === exceptionId));
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.revokeIpException(exceptionId, owner)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true, 'revocation must explicitly classify local persistence failure');
    assert.deepEqual(
      internals.state.ip_exceptions.find((item) => item.id === exceptionId),
      beforeException,
      'failed revocation must restore the active IP exception'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'last-good state must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-130: failed actor-isolation release reports persistence conflict and keeps isolation active', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const actorKey = 'at-130-isolated-actor';
    const internals = f.store as unknown as {
      state: {
        actor_isolations: Record<string, {
          actor_key: string;
          actor_email: string;
          reason: string;
          isolated_until: string;
          strike_count: number;
          active: boolean;
        }>;
        audit_logs: Array<{ event_type: string }>;
      };
      persistToDisk: () => boolean;
    };
    internals.state.actor_isolations[actorKey] = {
      actor_key: actorKey,
      actor_email: 'at-130@example.invalid',
      reason: 'Synthetic persistence rollback fixture',
      isolated_until: new Date(Date.now() + 60_000).toISOString(),
      strike_count: 1,
      active: true,
    };
    assert.equal(internals.persistToDisk(), true, 'active isolation fixture must be durably seeded');

    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.clearActorIsolation(actorKey, owner)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true, 'release must explicitly classify local persistence failure');
    assert.equal(internals.state.actor_isolations[actorKey]?.active, true, 'failed release must retain the active isolation');
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'last-good state must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-131: offline reconciliation preserves per-item outcomes when one mutation fails and a later mutation commits', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        descendants: Array<{ id: string; name: string }>;
        ucre_records: Array<{ creation_id: string }>;
        processed_tx_ids: string[];
        receipt_outbox: Record<string, unknown>;
        sync_revisions: { descendants: number };
      };
    };
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const beforeDescendantIds = new Set(internals.state.descendants.map((item) => item.id));

    const mutations = [
      {
        id: 'at-131-first',
        actor_id: owner.id,
        transaction_id: 'at-131-first',
        endpoint: '/api/descendants',
        method: 'POST',
        base_revision: baseRevision,
        payload: { name: 'AT-131 failed first item', purpose: 'Must remain queued after failed commit.' },
      },
      {
        id: 'at-131-second',
        actor_id: owner.id,
        transaction_id: 'at-131-second',
        endpoint: '/api/descendants',
        method: 'POST',
        base_revision: baseRevision,
        payload: { name: 'AT-131 committed second item', purpose: 'Must commit independently after the first failure.' },
      },
    ];

    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === f.dataFile) {
        injected = true;
        const error = new Error('Injected one-item offline persistence failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const out = f.store.reconcileOfflineMutations(mutations as never, owner);

    assert.equal(injected, true, 'the first mutation must encounter the injected primary-write failure');
    assert.equal(out.results.length, 2, 'the batch must retain one result per submitted mutation');
    assert.equal(out.results[0].transaction_id, 'at-131-first');
    assert.equal(out.results[0].status, 'error');
    assert.equal(out.results[0].persistence_failed, true);
    assert.equal(out.results[1].transaction_id, 'at-131-second');
    assert.equal(out.results[1].status, 'applied');
    assert.equal(out.results[1].persistence_failed, undefined);

    const descendants = internals.state.descendants;
    assert.equal(descendants.some((item) => item.name === 'AT-131 failed first item'), false);
    const committed = descendants.find((item) => item.name === 'AT-131 committed second item');
    assert.ok(committed, 'the later independent mutation must remain committed');
    assert.equal(descendants.filter((item) => !beforeDescendantIds.has(item.id)).length, 1);
    assert.equal(internals.state.ucre_records.some((item) => item.creation_id === committed.id), true);
    assert.equal(internals.state.processed_tx_ids.includes('at-131-first'), false, 'failed transaction must remain retryable');
    assert.equal(internals.state.processed_tx_ids.includes('at-131-second'), true, 'committed transaction must be idempotently recorded');
    assert.equal(internals.state.receipt_outbox['at-131-first'], undefined, 'failed primary commit must roll back the pending outbox entry');
    assert.ok(internals.state.receipt_outbox['at-131-second'], 'successful independent commit must persist its outbox entry');
    assert.equal(out.current_revision, baseRevision + 1, 'only the committed mutation may advance the revision');
    assert.ok(fs.existsSync(f.dataFile), 'the successful later mutation must leave a durable primary file');
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-132: offline mutation remains committed and idempotent when only the final reconciliation audit write fails', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  let primaryRenames = 0;
  let injected = false;
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        descendants: Array<{ id: string; name: string }>;
        processed_tx_ids: string[];
      };
    };
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const mutation = {
      id: 'at-132-audit-boundary',
      actor_id: owner.id,
      transaction_id: 'at-132-audit-boundary',
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: baseRevision,
      payload: { name: 'AT-132 durable mutation', purpose: 'The mutation commit must survive a later audit-only failure.' },
    };

    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (String(newPath) === f.dataFile) {
        primaryRenames += 1;
        if (primaryRenames === 2) {
          injected = true;
          const error = new Error('Injected reconciliation audit persistence failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const first = f.store.reconcileOfflineMutations([mutation] as never, owner);
    assert.equal(injected, true, 'the failure must target the final audit commit, after the mutation commit');
    assert.equal(first.results[0].status, 'applied', 'the already-committed mutation must remain reported as applied');
    assert.equal(first.results[0].persistence_failed, undefined);
    assert.equal(first.audit_persisted, false, 'the separate final audit failure must be surfaced explicitly');
    assert.equal(internals.state.processed_tx_ids.includes('at-132-audit-boundary'), true);
    const committed = internals.state.descendants.filter((item) => item.name === 'AT-132 durable mutation');
    assert.equal(committed.length, 1, 'the mutation must exist exactly once after the audit-only failure');
    const committedRevision = f.store.getCurrentDescendantSyncRevision();

    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    const replay = f.store.reconcileOfflineMutations([mutation] as never, owner);
    assert.equal(replay.results[0].status, 'already_applied_idempotent');
    assert.equal(replay.audit_persisted, true, 'a later replay may safely persist its reconciliation audit');
    assert.equal(f.store.getCurrentDescendantSyncRevision(), committedRevision);
    assert.equal(
      internals.state.descendants.filter((item) => item.name === 'AT-132 durable mutation').length,
      1,
      'idempotent replay must not duplicate the committed descendant'
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-133: offline reconciliation rejects mutations authored by another or unknown account', () => {
  const f = fixture();
  try {
    const users = f.store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'Owner and Steward fixtures must exist');
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const internals = f.store as unknown as {
      state: { descendants: Array<{ id: string; name: string }>; processed_tx_ids: string[] };
    };
    const beforeCount = internals.state.descendants.length;
    const mutations = [
      {
        id: 'at-133-foreign-actor',
        actor_id: steward.id,
        transaction_id: 'at-133-foreign-actor',
        endpoint: '/api/descendants',
        method: 'POST',
        base_revision: baseRevision,
        payload: { name: 'Must not inherit Owner session' },
      },
      {
        id: 'at-133-legacy-unbound',
        transaction_id: 'at-133-legacy-unbound',
        endpoint: '/api/descendants',
        method: 'POST',
        base_revision: baseRevision,
        payload: { name: 'Legacy unbound mutation must be retained' },
      },
    ];

    const out = f.store.reconcileOfflineMutations(mutations as never, owner);
    assert.equal(out.results.length, 2, 'each submitted queue entry must receive an outcome');
    assert.equal(out.results[0].status, 'rejected_unauthorized');
    assert.match(out.results[0].message, /different or unknown account/i);
    assert.equal(out.results[1].status, 'rejected_unauthorized');
    assert.match(out.results[1].message, /different or unknown account/i);
    assert.equal(internals.state.descendants.length, beforeCount, 'neither mutation may execute with Owner authority');
    assert.equal(internals.state.processed_tx_ids.includes('at-133-foreign-actor'), false);
    assert.equal(internals.state.processed_tx_ids.includes('at-133-legacy-unbound'), false);
    assert.equal(f.store.getCurrentDescendantSyncRevision(), baseRevision, 'rejected mutations must not advance the sync revision');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-135: an evicted offline transaction ID cannot bypass the stale base-revision conflict guard', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        descendants: Array<{ id: string; name: string }>;
        processed_tx_ids: string[];
        sync_revisions: { descendants: number };
      };
    };
    const beforeCount = internals.state.descendants.length;
    const originalTransactionId = 'at-135-evicted-transaction';
    internals.state.sync_revisions.descendants = 2505;
    internals.state.processed_tx_ids = Array.from({ length: 2000 }, (_, index) => `at-135-retained-${index}`);
    assert.equal(internals.state.processed_tx_ids.includes(originalTransactionId), false);

    const out = f.store.reconcileOfflineMutations([{
      id: 'at-135-replayed-queue-entry',
      actor_id: owner.id,
      transaction_id: originalTransactionId,
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: 5,
      payload: { name: 'AT-135 stale replay must not create a duplicate' },
      created_at: new Date(0).toISOString(),
      label: 'AT-135 stale replay',
    }], owner);

    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].status, 'conflict_review');
    assert.match(out.results[0].message, /Revision conflict/);
    assert.equal(internals.state.descendants.length, beforeCount);
    assert.equal(internals.state.processed_tx_ids.includes(originalTransactionId), false);
    assert.equal(f.store.getCurrentDescendantSyncRevision(), 2505);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-134: expired actor isolation remains active when automatic expiry cannot be durably committed', () => {
  const f = fixture();
  try {
    const actorKey = 'at-133-expired-isolation';
    const internals = f.store as unknown as {
      state: {
        actor_isolations: Record<string, {
          actor_key: string;
          actor_email: string;
          reason: string;
          isolated_until: string;
          strike_count: number;
          active: boolean;
        }>;
        audit_logs: Array<{ event_type: string }>;
      };
      persistToDisk: () => boolean;
    };
    internals.state.actor_isolations[actorKey] = {
      actor_key: actorKey,
      actor_email: 'at-133@example.invalid',
      reason: 'Synthetic expired-isolation persistence fixture',
      isolated_until: new Date(Date.now() - 60_000).toISOString(),
      strike_count: 2,
      active: true,
    };
    assert.equal(internals.persistToDisk(), true, 'the expired-but-active isolation fixture must be durably seeded');
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);

    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.getActiveActorIsolation(actorKey)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result?.active, true, 'failed expiry persistence must not lift the active restriction');
    assert.equal(internals.state.actor_isolations[actorKey]?.active, true);
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the expiry persistence failure must remain visible in memory'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(
      fs.readFileSync(`${f.dataFile}.last-good`),
      beforeLastGood,
      'last-good state must remain byte-for-byte unchanged'
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-135: failed Owner connection-channel update reports persistence failure and preserves approval state', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const sector = f.store.listSectorsForUser(owner)[0];
    assert.ok(sector, 'fixture must provide an Owner-visible sector');
    const registered = f.store.registerConnectionChannel({
      name: 'AT-135 persistence boundary',
      direction: 'internal_to_internal',
      source_kind: 'core_sector',
      source_id: sector.id,
      source_label: sector.name,
      target_kind: 'core_sector',
      target_id: sector.id,
      target_label: sector.name,
      data_scope: 'Metadata-only synthetic test',
      can_read: true,
      can_write: false,
    }, owner);
    assert.ok(registered.channel, 'synthetic channel must be created before failure injection');
    const channelId = registered.channel.id;
    const internals = f.store as unknown as {
      state: {
        connection_channels: Array<{
          id: string;
          status: string;
          owner_approved: boolean;
          revoked_at: string | null;
        }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const before = structuredClone(internals.state.connection_channels.find((channel) => channel.id === channelId)!);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);

    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.updateConnectionChannelStatus(channelId, { status: 'revoked' }, owner)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true, 'store outcome must explicitly identify the durable-write failure');
    assert.equal(attempt.result.error?.length! > 0, true);
    assert.deepEqual(
      internals.state.connection_channels.find((channel) => channel.id === channelId),
      before,
      'failed revocation must restore the previous channel approval and status'
    );
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'CONNECTION_CHANNEL_REVOKED' && entry.resource_id === channelId),
      false,
      'uncommitted revocation audit must not remain in the state'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence diagnostic must remain visible in memory'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary file must remain byte-for-byte unchanged');
    assert.deepEqual(
      fs.readFileSync(`${f.dataFile}.last-good`),
      beforeLastGood,
      'last-good file must remain byte-for-byte unchanged'
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-136: authoritative offline receipt and bounded archive outbox commit atomically and survive restart', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        offline_tx_receipts: Record<string, {
          actor_id: string;
          request_fingerprint: string;
          base_revision: number;
          endpoint: string;
          method: string;
          committed_at: string;
        }>;
        receipt_outbox: Record<string, {
          tx_id: string;
          actor_id: string;
          request_fingerprint: string;
          base_revision: number;
          endpoint: string;
          method: string;
          committed_at: string;
          outcome: 'applied';
        }>;
      };
    };
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const mutation = {
      id: 'at-136-outbox-atomic',
      actor_id: owner.id,
      transaction_id: 'at-136-outbox-atomic',
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: baseRevision,
      payload: { name: 'AT-136 outbox atomic commit', purpose: 'Receipt and pending archive work must share one durable commit.' },
      created_at: new Date(0).toISOString(),
      label: 'AT-136',
    };

    const result = f.store.reconcileOfflineMutations([mutation] as never, owner);
    assert.equal(result.results[0].status, 'applied');
    const authoritative = internals.state.offline_tx_receipts['at-136-outbox-atomic'];
    const pending = internals.state.receipt_outbox['at-136-outbox-atomic'];
    assert.ok(authoritative, 'authoritative receipt remains present');
    assert.ok(pending, 'matching archive outbox entry is enqueued');
    assert.equal(pending.tx_id, 'at-136-outbox-atomic');
    assert.equal(pending.actor_id, authoritative.actor_id);
    assert.equal(pending.request_fingerprint, authoritative.request_fingerprint);
    assert.equal(pending.base_revision, authoritative.base_revision);
    assert.equal(pending.endpoint, authoritative.endpoint);
    assert.equal(pending.method, authoritative.method);
    assert.equal(pending.committed_at, authoritative.committed_at);

    const restarted = new RecursiveEarthStore({
      dataFile: f.dataFile,
      backupRoot: path.join(f.root, 'backups'),
    }) as unknown as { state: { offline_tx_receipts: Record<string, unknown>; receipt_outbox: Record<string, unknown> } };
    assert.deepEqual(restarted.state.offline_tx_receipts['at-136-outbox-atomic'], authoritative);
    assert.deepEqual(restarted.state.receipt_outbox['at-136-outbox-atomic'], pending);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-137: full receipt outbox backpressures reconciliation without mutating authoritative state', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        receipt_outbox: Record<string, unknown>;
        offline_tx_receipts: Record<string, unknown>;
        processed_tx_ids: string[];
        descendants: Array<{ id: string; name: string }>;
      };
    };
    let full: Record<string, never> = {};
    for (let index = 0; index < 512; index += 1) {
      const txId = `at-137-pending-${index}`;
      const committedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
      full = enqueueReceiptOutboxEntry(full, txId, {
        actor_id: owner.id,
        request_fingerprint: index.toString(16).padStart(64, '0'),
        base_revision: 1,
        endpoint: '/api/descendants',
        method: 'POST',
        committed_at: committedAt,
      }) as Record<string, never>;
    }
    internals.state.receipt_outbox = full;
    const beforeDescendants = internals.state.descendants.length;
    const beforeRevision = f.store.getCurrentDescendantSyncRevision();
    const mutation = {
      id: 'at-137-capacity-backpressure',
      actor_id: owner.id,
      transaction_id: 'at-137-capacity-backpressure',
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: beforeRevision,
      payload: { name: 'AT-137 must remain queued', purpose: 'Outbox capacity must not lose authoritative receipts.' },
      created_at: new Date(0).toISOString(),
      label: 'AT-137',
    };

    const result = f.store.reconcileOfflineMutations([mutation] as never, owner);
    assert.equal(result.results[0].status, 'error');
    assert.match(result.results[0].message, /bounded capacity/i);
    assert.equal(internals.state.descendants.length, beforeDescendants);
    assert.equal(internals.state.offline_tx_receipts['at-137-capacity-backpressure'], undefined);
    assert.equal(internals.state.processed_tx_ids.includes('at-137-capacity-backpressure'), false);
    assert.equal(f.store.getCurrentDescendantSyncRevision(), beforeRevision);
    assert.equal(Object.keys(internals.state.receipt_outbox).length, 512);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-138: malformed persisted receipt outbox fails closed without resetting or applying mutations', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        receipt_outbox: Record<string, unknown>;
        offline_tx_receipts: Record<string, unknown>;
        descendants: Array<{ id: string; name: string }>;
      };
    };
    internals.state.receipt_outbox = null as unknown as Record<string, unknown>;
    const beforeDescendants = internals.state.descendants.length;
    const beforeReceipts = Object.keys(internals.state.offline_tx_receipts).length;
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const mutation = {
      id: 'at-138-invalid-outbox',
      actor_id: owner.id,
      transaction_id: 'at-138-invalid-outbox',
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: baseRevision,
      payload: { name: 'AT-138 must not apply', purpose: 'Corrupt outbox state must not be silently reset.' },
      created_at: new Date(0).toISOString(),
      label: 'AT-138',
    };

    const result = f.store.reconcileOfflineMutations([mutation] as never, owner);
    assert.equal(result.results[0].status, 'error');
    assert.match(result.results[0].message, /outbox state is invalid/i);
    assert.equal(internals.state.receipt_outbox, null, 'malformed state must remain visible for integrity review');
    assert.equal(internals.state.descendants.length, beforeDescendants);
    assert.equal(Object.keys(internals.state.offline_tx_receipts).length, beforeReceipts);
    assert.equal(f.store.getCurrentDescendantSyncRevision(), baseRevision);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('PERSIST-POST-RENAME-PRIMARY: directory fsync uncertainty restores exact primary and last-good bytes', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as {
      state: { owner_email: string; audit_logs: Array<{ event_type: string }> };
      lastPersistError: string | null;
      persistToDisk: (targetState: unknown) => boolean;
    };
    const beforeState = structuredClone(internals.state);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const proposed = structuredClone(internals.state);
    proposed.owner_email = 'at-139-uncommitted-primary@example.invalid';

    const attempt = withDirectoryFsyncFailure(f.root, 1, () => internals.persistToDisk(proposed));

    assert.equal(attempt.injected, true, 'failure must occur after the primary rename at its directory fsync barrier');
    assert.equal(attempt.result, false);
    assert.equal(internals.state.owner_email, beforeState.owner_email, 'the canonical in-memory state must remain unchanged');
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary bytes must be restored exactly');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'last-good bytes must remain exact');
    assert.match(internals.lastPersistError || '', /commit|durab|fsync/i);
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('PERSIST-POST-RENAME-LAST-GOOD: directory fsync uncertainty restores both files byte-for-byte', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as {
      state: { owner_email: string; audit_logs: Array<{ event_type: string }> };
      lastPersistError: string | null;
      persistToDisk: (targetState: unknown) => boolean;
    };
    const beforeState = structuredClone(internals.state);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const proposed = structuredClone(internals.state);
    proposed.owner_email = 'at-140-uncommitted-last-good@example.invalid';

    // The first directory barrier belongs to the primary rename; fail the second,
    // which follows publication of the .last-good rename.
    const attempt = withDirectoryFsyncFailure(f.root, 2, () => internals.persistToDisk(proposed));

    assert.equal(attempt.injected, true, 'failure must occur after .last-good rename at its directory fsync barrier');
    assert.equal(attempt.result, false);
    assert.equal(internals.state.owner_email, beforeState.owner_email, 'the canonical in-memory state must remain unchanged');
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary bytes must be restored exactly');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, '.last-good bytes must be restored exactly');
    assert.match(internals.lastPersistError || '', /commit|durab|fsync/i);
    assert.ok(internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('PERSIST-ROLLBACK-UNCERTAIN: failed rollback durability blocks every subsequent store write', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as {
      state: { owner_email: string };
      lastPersistError: string | null;
      persistenceBlockedOnCorruption: boolean;
      persistToDisk: (targetState: unknown) => boolean;
    };
    const beforeState = structuredClone(internals.state);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const proposed = structuredClone(internals.state);
    proposed.owner_email = 'rollback-uncertain@example.invalid';

    // First directory barrier: proposed primary was renamed, then fsync failed.
    // Second barrier: exact-byte rollback was also published, but its fsync failed.
    const attempt = withDirectoryFsyncFailure(f.root, [1, 2], () => internals.persistToDisk(proposed));

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result, false);
    assert.equal(internals.persistenceBlockedOnCorruption, true, 'uncertain rollback must block future persistence');
    assert.equal(internals.state.owner_email, beforeState.owner_email);
    assert.match(internals.lastPersistError || '', /rollback failed|blocked/i);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'rollback bytes are present but durability is unconfirmed');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood);

    const beforeBlockedAttempt = fs.readFileSync(f.dataFile);
    const blocked = internals.persistToDisk(proposed);
    assert.equal(blocked, false, 'a later write must be rejected while rollback durability is uncertain');
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeBlockedAttempt, 'blocked write must not change the primary file');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('store startup and expiry scans preserve staging directories not owned by this process', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-startup-stage-preservation-'));
  const backupRoot = path.join(root, 'backups');
  const stagingRoot = path.join(backupRoot, 'staging');
  const startupStage = path.join(stagingRoot, 're-import-stage-startup-owner');
  const startupMarker = path.join(startupStage, 'payload.marker');
  fs.mkdirSync(startupStage, { recursive: true, mode: 0o700 });
  fs.writeFileSync(startupMarker, 'preserve-startup-stage');
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(root, '.recursive-earth-state.json'),
      backupRoot,
    });
    assert.equal(
      fs.readFileSync(startupMarker, 'utf8'),
      'preserve-startup-stage',
      'startup must not delete a staging directory that may be active in another process',
    );

    const expiryStage = path.join(stagingRoot, 're-import-stage-expiry-owner');
    const expiryMarker = path.join(expiryStage, 'payload.marker');
    fs.mkdirSync(expiryStage, { recursive: true, mode: 0o700 });
    fs.writeFileSync(expiryMarker, 'preserve-expiry-scan-stage');
    const old = new Date(Date.now() - 30 * 60 * 1000);
    fs.utimesSync(expiryStage, old, old);
    (store as unknown as { pruneExpiredStagedImports(): void }).pruneExpiredStagedImports();
    assert.equal(
      fs.readFileSync(expiryMarker, 'utf8'),
      'preserve-expiry-scan-stage',
      'process-local expiry pruning must not sweep staging directories owned by other processes',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
