import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store.ts';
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


test('AT-160: session revocation exposes durable write failure separately from invalid session state', () => {
  const f = fixture();
  try {
    const sid = 'at-160-session-revocation';
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.revokeSessionWithOutcome(sid));
    assert.equal(attempt.injected, true, 'the primary persistence failure must be injected');
    assert.deepEqual(attempt.result, { ok: false, persistenceFailed: true });
    assert.equal(f.store.isSessionRevoked(sid), false, 'failed durable revocation must leave session active');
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
    assert.equal(
      f.store.getIpProtectionSnapshot().active_isolations.some((item) => item.actor_key === actorKey),
      true,
      'an expired-but-still-active restriction must remain visible until expiry is durably committed'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the expiry persistence failure must remain visible in memory'
    );
    assert.equal(
      internals.state.audit_logs.some(
        (entry) => entry.event_type === 'ACTOR_ISOLATION_EXPIRED' && (entry as { resource_id?: string }).resource_id === actorKey
      ),
      false,
      'a failed expiry must not leave behind an audit claiming the restriction was released'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'failed expiry must preserve primary bytes before restart');
    assert.deepEqual(
      fs.readFileSync(`${f.dataFile}.last-good`),
      beforeLastGood,
      'failed expiry must preserve last-good bytes before restart'
    );
    const restarted = new RecursiveEarthStore({
      dataFile: f.dataFile,
      backupRoot: path.join(f.root, 'backups'),
    });
    assert.equal(
      restarted.getIpProtectionSnapshot().active_isolations.some((item) => item.actor_key === actorKey),
      true,
      'restart must load the still-active restriction from the durable state'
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


test('AT-136: offline replay returns its original durable receipt after restart and rejects transaction-ID payload reuse', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const baseRevision = f.store.getCurrentDescendantSyncRevision();
    const mutation: OfflineMutation = {
      id: 'at-136-receipt',
      actor_id: owner.id,
      transaction_id: 'at-136-receipt',
      base_revision: baseRevision,
      endpoint: '/api/descendants',
      method: 'POST',
      payload: { name: 'AT-136 receipt-backed descendant', purpose: 'Receipt restart verification.' },
      created_at: new Date(0).toISOString(),
      label: 'AT-136 receipt',
    };

    const first = f.store.reconcileOfflineMutations([mutation], owner);
    assert.equal(first.results[0]?.status, 'applied');
    assert.equal(first.results[0]?.receipt?.transaction_id, mutation.transaction_id);
    assert.equal(first.results[0]?.receipt?.request_fingerprint.length, 64);
    assert.equal(first.results[0]?.receipt?.message, first.results[0]?.message);

    const reopened = new RecursiveEarthStore({
      dataFile: f.dataFile,
      backupRoot: path.join(f.root, 'backups'),
    });
    const reopenedOwner = reopened.listUsersForOwner().find((user) => user.role === 'owner')!;
    const replay = reopened.reconcileOfflineMutations([mutation], reopenedOwner);
    assert.equal(replay.results[0]?.status, 'already_applied_idempotent');
    assert.equal(replay.results[0]?.receipt?.message, first.results[0]?.message);
    assert.equal(replay.results[0]?.current_revision, first.results[0]?.current_revision);
    assert.equal(
      (reopened as unknown as { state: { descendants: Array<{ name: string }> } }).state.descendants
        .filter((item) => item.name === 'AT-136 receipt-backed descendant').length,
      1,
      'replay after restart must not duplicate the committed mutation',
    );

    const altered = {
      ...mutation,
      payload: { name: 'AT-136 altered payload', purpose: 'Reusing an applied transaction ID must be rejected.' },
    };
    const reused = reopened.reconcileOfflineMutations([altered], reopenedOwner);
    assert.equal(reused.results[0]?.status, 'conflict_review');
    assert.match(reused.results[0]?.message || '', /different request payload/i);
    assert.equal(
      (reopened as unknown as { state: { descendants: Array<{ name: string }> } }).state.descendants
        .some((item) => item.name === 'AT-136 altered payload'),
      false,
    );

    const steward = reopened.listUsersForOwner().find((user) => user.role === 'steward')!;
    const crossAccountReuse = reopened.reconcileOfflineMutations([{
      ...mutation,
      actor_id: steward.id,
    }], steward);
    assert.equal(crossAccountReuse.results[0]?.status, 'rejected_unauthorized');
    assert.match(crossAccountReuse.results[0]?.message || '', /different account/i);
    assert.equal(crossAccountReuse.results[0]?.receipt, undefined, 'a receipt must never cross account boundaries');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-137: connection channel registration propagates a failed policy audit while keeping the channel blocked', () => {
  const f = fixture();
  try {
    const steward = f.store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.registerConnectionChannel({
      name: 'AT-137 denied external channel',
      direction: 'internal_to_external',
      source_kind: 'core_sector',
      source_id: '20000000-0000-4000-8000-000000000001',
      source_label: 'Synthetic source sector',
      target_kind: 'external_service',
      target_id: 'at-137-external-target',
      target_label: 'Synthetic external target',
      data_scope: 'metadata only',
      can_read: true,
      can_write: false,
    }, steward));

    assert.equal(attempt.injected, true, 'policy denial audit write must be the injected failure');
    assert.equal(attempt.result.ok, false, 'external integration must remain denied');
    assert.equal(attempt.result.persistenceFailed, true, 'registration must propagate the failed policy audit');
    assert.equal(attempt.result.evaluation.persistenceFailed, true);
    assert.equal(attempt.result.channel?.status, 'blocked', 'a failed audit must never produce an approved channel');
    const persisted = JSON.parse(fs.readFileSync(f.dataFile, 'utf8')) as {
      connection_channels?: Array<{ id: string; status: string }>;
    };
    const saved = persisted.connection_channels?.find((item) => item.id === attempt.result.channel?.id);
    assert.equal(saved?.status, 'blocked', 'only the blocked channel state may be committed');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-138: governed connection probe rolls back usage accounting when its final durable commit fails', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  let primaryRenames = 0;
  let injected = false;
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const sector = f.store.listSectorsForUser(owner)[0];
    assert.ok(sector, 'fixture must provide an Owner-visible sector');
    const registered = f.store.registerConnectionChannel({
      name: 'AT-138 usage transaction',
      direction: 'internal_to_internal',
      source_kind: 'core_sector',
      source_id: sector.id,
      source_label: sector.name,
      target_kind: 'core_sector',
      target_id: sector.id,
      target_label: sector.name,
      data_scope: 'Read-only synthetic probe',
      can_read: true,
      can_write: false,
      allowed_actions: ['read_metadata'],
      rate_limit_rpm: 600,
    }, owner);
    assert.ok(registered.channel);
    const channelId = registered.channel.id;
    const internals = f.store as unknown as {
      state: {
        connection_channels: Array<{ id: string; usage_count: number; last_connected_at: string | null }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const before = structuredClone(internals.state.connection_channels.find((item) => item.id === channelId)!);

    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (String(newPath) === f.dataFile) {
        primaryRenames += 1;
        if (primaryRenames === 2) {
          injected = true;
          const error = new Error('Injected connection usage commit failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;

    const out = f.store.invokeGovernedChannelProbe(channelId, 'read', owner);
    assert.equal(injected, true, 'the second primary write must target usage accounting after policy evaluation audit');
    assert.equal(out.ok, false);
    assert.equal(out.persistenceFailed, true);
    const after = internals.state.connection_channels.find((item) => item.id === channelId)!;
    assert.equal(after.usage_count, before.usage_count, 'failed usage commit must not consume durable quota');
    assert.equal(after.last_connected_at, before.last_connected_at, 'failed usage commit must restore last-connected metadata');
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'CONNECTION_GATEWAY_EXECUTED' && entry.resource_id === channelId),
      false,
      'uncommitted execution audit must be rolled back',
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'CONNECTION_GOVERNANCE_EVALUATED' && entry.resource_id === sector.id + '->' + sector.id),
      'the independently committed policy-evaluation audit remains intact',
    );
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-151: a processed legacy transaction without a verifiable receipt requires review and is never acknowledged as idempotent', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        descendants: Array<{ id: string; name: string }>;
        processed_tx_ids: string[];
        processed_tx_receipts: Array<{ transaction_id: string }>;
      };
    };
    const beforeCount = internals.state.descendants.length;
    const beforeRevision = f.store.getCurrentDescendantSyncRevision();
    const transactionId = 'at-151-legacy-without-receipt';
    internals.state.processed_tx_ids = [transactionId];
    internals.state.processed_tx_receipts = [];

    const out = f.store.reconcileOfflineMutations([{
      id: transactionId,
      actor_id: owner.id,
      transaction_id: transactionId,
      endpoint: '/api/descendants',
      method: 'POST',
      base_revision: beforeRevision,
      payload: { name: 'AT-151 must not be silently acknowledged' },
      created_at: new Date(0).toISOString(),
      label: 'AT-151 legacy marker',
    }], owner);

    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].status, 'conflict_review');
    assert.match(out.results[0].message, /receipt.*unavailable|missing.*receipt|legacy.*review/i);
    assert.equal(out.results[0].receipt, undefined, 'an unverifiable receipt must never be fabricated or disclosed');
    assert.equal(internals.state.descendants.length, beforeCount, 'a legacy marker must never execute a second mutation');
    assert.equal(internals.state.processed_tx_ids.includes(transactionId), true, 'the legacy marker must be retained');
    assert.equal(internals.state.processed_tx_receipts.length, 0, 'the missing receipt must not be synthesized');
    assert.equal(f.store.getCurrentDescendantSyncRevision(), beforeRevision, 'review-only outcomes must not advance revision');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-152: Owner passkey registration rolls back when its durable commit fails', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        owner_passkeys: Array<{ id: string; label: string }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.registerOwnerPasskeyMeta({ label: 'AT-152 synthetic passkey', rp_id: 'recursive.earth' }, owner)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.equal(internals.state.owner_passkeys.some((item) => item.label === 'AT-152 synthetic passkey'), false);
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'OWNER_PASSKEY_META_REGISTERED'),
      false,
      'uncommitted registration audit must be rolled back'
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

test('AT-153: Owner passkey removal exposes persistenceFailed and retains metadata when its durable commit fails', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const registered = f.store.registerOwnerPasskeyMeta(
      { label: 'AT-153 synthetic passkey', rp_id: 'recursive.earth' },
      owner
    );
    assert.equal(registered.ok, true);
    assert.ok(registered.passkey);
    const passkeyId = registered.passkey.id;
    const internals = f.store as unknown as {
      state: {
        owner_passkeys: Array<{ id: string; label: string }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    const attempt = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.removeOwnerPasskeyMeta(passkeyId, owner)
    );

    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true, 'removal must explicitly classify local persistence failure');
    assert.equal(attempt.result.notFound, undefined);
    assert.equal(internals.state.owner_passkeys.some((item) => item.id === passkeyId), true, 'failed removal must retain passkey metadata');
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'OWNER_PASSKEY_META_REMOVED' && entry.resource_id === passkeyId),
      false,
      'uncommitted removal audit must be rolled back'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'OWNER_PASSKEY_META_REGISTERED' && entry.resource_id === passkeyId),
      'the independently committed registration audit must remain'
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

test('AT-154: failed Owner claim commit restores credentials and reports persistence failure', () => {
  const f = fixture();
  const previousSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const previousPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  try {
    delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'at-154-test-claim-secret-at-least-32';
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        owner_claimed: boolean;
        users: Array<{ id: string; password_hash: string; updated_at: string }>;
        audit_logs: Array<{ event_type: string }>;
      };
    };
    const beforeOwner = structuredClone(internals.state.users.find((user) => user.id === owner.id)!);
    let beforePrimary = Buffer.alloc(0);
    let beforeLastGood = Buffer.alloc(0);
    assert.equal(internals.state.owner_claimed, false);

    const originalRename = fs.renameSync;
    let commitFailureArmed = false;
    let injected = false;
    const storeInternals = f.store as unknown as {
      createPreOperationBackup: (...args: unknown[]) => unknown;
    };
    const originalCreateBackup = storeInternals.createPreOperationBackup.bind(f.store);
    storeInternals.createPreOperationBackup = (...args: unknown[]) => {
      const backup = originalCreateBackup(...args);
      assert.ok(backup, 'mandatory pre-operation backup must succeed before injecting the state commit failure');
      beforePrimary = fs.readFileSync(f.dataFile);
      beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
      commitFailureArmed = true;
      return backup;
    };
    let attempt: ReturnType<typeof f.store.claimOwnerPassword>;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
        if (commitFailureArmed && !injected && String(newPath) === f.dataFile) {
          injected = true;
          const error = new Error('Injected Owner claim state commit failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
        return originalRename(oldPath, newPath);
      }) as typeof fs.renameSync;
      attempt = f.store.claimOwnerPassword(owner.email, 'AT-154-safe-test-password', 'at-154-test-claim-secret-at-least-32');
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }

    assert.equal(injected, true, 'failure must be injected after the mandatory pre-operation backup succeeds');
    assert.ok(beforePrimary.length > 0, 'post-backup primary baseline must be captured');
    assert.ok(beforeLastGood.length > 0, 'post-backup last-good baseline must be captured');
    assert.equal(attempt!.ok, false);
    assert.equal(attempt!.persistenceFailed, true);
    assert.equal(internals.state.owner_claimed, false, 'failed claim must not mark Owner authority as claimed');
    assert.deepEqual(
      internals.state.users.find((user) => user.id === owner.id),
      beforeOwner,
      'failed claim must restore the original password hash and updated timestamp'
    );
    assert.equal(
      internals.state.audit_logs.some((entry) => entry.event_type === 'OWNER_AUTHORITY_CLAIMED'),
      false,
      'uncommitted Owner-claim audit must not survive rollback'
    );
    assert.ok(
      internals.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'last-good state must remain byte-for-byte unchanged');
  } finally {
    if (previousSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = previousSecret;
    if (previousPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = previousPasscode;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-155: Owner claim aborts before credential mutation when mandatory pre-operation backup fails', () => {
  const f = fixture();
  const previousSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const previousPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  try {
    delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'at-155-test-claim-secret-at-least-32';
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internals = f.store as unknown as {
      state: {
        owner_claimed: boolean;
        users: Array<{ id: string; password_hash: string; updated_at: string }>;
      };
      createPreOperationBackup: (...args: unknown[]) => null;
    };
    const beforeOwner = structuredClone(internals.state.users.find((user) => user.id === owner.id)!);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
    internals.createPreOperationBackup = () => null;

    const out = f.store.claimOwnerPassword(owner.email, 'AT-155-safe-test-password', 'at-155-test-claim-secret-at-least-32');

    assert.equal(out.ok, false);
    assert.equal(out.persistenceFailed, undefined, 'backup refusal is distinct from a failed state commit');
    assert.equal(internals.state.owner_claimed, false);
    assert.deepEqual(internals.state.users.find((user) => user.id === owner.id), beforeOwner);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'backup failure must leave primary bytes unchanged');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'backup failure must leave last-good bytes unchanged');
  } finally {
    if (previousSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = previousSecret;
    if (previousPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = previousPasscode;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});



test('AT-156: failed incident commit rolls back audit, automatic isolation, and anomaly-monitor history as one transaction', () => {
  const f = fixture();
  try {
    const actorKey = 'at-156-actor';
    const actorEmail = 'at-156@example.invalid';
    const input = {
      category: 'api_enumeration' as const,
      severity: 'warning' as const,
      actor_id: actorKey,
      actor_email: actorEmail,
      source_ip: '192.0.2.156',
      endpoint: '/api/at-156-probe',
      details: 'Synthetic anomaly transaction boundary test.',
      action_taken: 'rate_limited_429' as const,
      trackAnomaly: true,
    };

    for (let index = 0; index < 14; index += 1) {
      const committed = f.store.recordSecurityIncident(input);
      assert.equal(committed.persistenceFailed, undefined, 'the first fourteen probes must commit');
      assert.equal(committed.temporaryIsolationApplied, false);
    }

    const internals = f.store as unknown as {
      state: {
        security_incidents: Array<{ id: string; category: string }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
        actor_isolations: Record<string, { active: boolean; reason?: string }>;
      };
    };
    const beforeIncidentIds = internals.state.security_incidents.map((item) => item.id);
    const beforeSecurityAuditIds = internals.state.audit_logs
      .filter((item) => item.event_type === 'SEC_API_ENUMERATION')
      .map((item) => item.resource_id);
    const beforePrimary = fs.readFileSync(f.dataFile);
    const beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);

    const failed = withPrimaryRenameFailure(
      f.dataFile,
      () => f.store.recordSecurityIncident(input)
    );

    assert.equal(failed.injected, true, 'the automatic-isolation transaction must reach the injected disk failure');
    assert.equal(failed.result.persistenceFailed, true);
    assert.equal(failed.result.temporaryIsolationApplied, false, 'uncommitted isolation must not be reported as applied');
    assert.deepEqual(
      internals.state.security_incidents.map((item) => item.id),
      beforeIncidentIds,
      'the incident must roll back with the failed transaction'
    );
    assert.deepEqual(
      internals.state.audit_logs
        .filter((item) => item.event_type === 'SEC_API_ENUMERATION')
        .map((item) => item.resource_id),
      beforeSecurityAuditIds,
      'the incident audit must roll back with the failed transaction'
    );
    assert.ok(
      internals.state.audit_logs.some((item) => item.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'the failed write diagnostic may remain, but the incident audit must not'
    );
    assert.equal(internals.state.actor_isolations[actorKey]?.active, undefined);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'failed transaction must preserve primary bytes');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'failed transaction must preserve last-good bytes');

    const retry = f.store.recordSecurityIncident(input);
    assert.equal(retry.persistenceFailed, undefined, 'the retried threshold probe must commit');
    assert.equal(retry.temporaryIsolationApplied, true, 'monitor history must roll back so this remains the fifteenth probe');
    assert.equal(internals.state.actor_isolations[actorKey]?.active, true);
    assert.match(
      internals.state.actor_isolations[actorKey]?.reason || '',
      /15 suspicious probes/,
      'the failed threshold increment must be rolled back before the successful retry'
    );

    const diskState = JSON.parse(fs.readFileSync(f.dataFile, 'utf-8')) as {
      security_incidents: Array<{ id: string }>;
      audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      actor_isolations: Record<string, { active: boolean }>;
    };
    const committedIncident = diskState.security_incidents[0];
    assert.ok(committedIncident, 'the incident must be present in the committed state');
    assert.equal(
      diskState.audit_logs.some((entry) => entry.event_type === 'SEC_API_ENUMERATION' && entry.resource_id === committedIncident.id),
      true,
      'the incident audit must share the same durable commit'
    );
    assert.equal(diskState.actor_isolations[actorKey]?.active, true, 'automatic isolation must share the same durable commit');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});


test('AT-157: successful isolation expiry commits the release and its audit together', () => {
  const f = fixture();
  try {
    const actorKey = 'at-157-expired-actor';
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
      };
      persistToDisk: () => boolean;
    };
    internals.state.actor_isolations[actorKey] = {
      actor_key: actorKey,
      actor_email: 'at-157@example.invalid',
      reason: 'Synthetic successful-expiry fixture',
      isolated_until: new Date(Date.now() - 60_000).toISOString(),
      strike_count: 1,
      active: true,
    };
    assert.equal(internals.persistToDisk(), true, 'expired active isolation must be durably seeded');

    assert.equal(f.store.getActiveActorIsolation(actorKey), null, 'successfully committed expiry must release the isolation');
    assert.equal(internals.state.actor_isolations[actorKey]?.active, false);

    const diskState = JSON.parse(fs.readFileSync(f.dataFile, 'utf-8')) as {
      actor_isolations: Record<string, { active: boolean }>;
      audit_logs: Array<{ event_type: string; resource_id: string | null }>;
    };
    assert.equal(diskState.actor_isolations[actorKey]?.active, false, 'release must be present in durable state');
    assert.equal(
      diskState.audit_logs.some((entry) => entry.event_type === 'ACTOR_ISOLATION_EXPIRED' && entry.resource_id === actorKey),
      true,
      'expiry audit must be present in the same durable state commit'
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-158: isolation expiry is idempotent across repeated lookups and store restart', () => {
  const f = fixture();
  try {
    const actorKey = 'at-158-expired-actor';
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
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
      persistToDisk: () => boolean;
    };
    internals.state.actor_isolations[actorKey] = {
      actor_key: actorKey,
      actor_email: 'at-158@example.invalid',
      reason: 'Synthetic idempotent-expiry fixture',
      isolated_until: new Date(Date.now() - 60_000).toISOString(),
      strike_count: 1,
      active: true,
    };
    assert.equal(internals.persistToDisk(), true, 'expired active isolation must be durably seeded');

    assert.equal(f.store.getActiveActorIsolation(actorKey), null);
    assert.equal(f.store.getActiveActorIsolation(actorKey), null, 'repeated lookup must remain released');
    const expiryAudits = () => internals.state.audit_logs.filter(
      (entry) => entry.event_type === 'ACTOR_ISOLATION_EXPIRED' && entry.resource_id === actorKey
    );
    assert.equal(expiryAudits().length, 1, 'repeated lookup must not duplicate the expiry audit');

    const restarted = new RecursiveEarthStore({
      dataFile: f.dataFile,
      backupRoot: path.join(f.root, 'backups'),
    });
    assert.equal(restarted.getActiveActorIsolation(actorKey), null, 'restart must preserve the committed release');
    const restartedInternals = restarted as unknown as {
      state: { audit_logs: Array<{ event_type: string; resource_id: string | null }> };
    };
    assert.equal(
      restartedInternals.state.audit_logs.filter(
        (entry) => entry.event_type === 'ACTOR_ISOLATION_EXPIRED' && entry.resource_id === actorKey
      ).length,
      1,
      'restart must retain exactly one durable expiry audit'
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-159: same-actor security-event burst preserves every incident and matching audit', async () => {
  const f = fixture();
  try {
    const actorKey = 'at-159-burst-actor';
    const total = 24;
    const input = (index: number) => ({
      category: 'api_enumeration' as const,
      severity: 'warning' as const,
      actor_id: actorKey,
      actor_email: 'at-159@example.invalid',
      source_ip: '192.0.2.159',
      endpoint: `/api/at-159-probe/${index}`,
      details: `Synthetic burst event ${index}`,
      action_taken: 'rate_limited_429' as const,
      trackAnomaly: true,
    });

    const outcomes = await Promise.all(
      Array.from({ length: total }, (_, index) => Promise.resolve().then(() => f.store.recordSecurityIncident(input(index))))
    );
    assert.equal(outcomes.length, total);
    assert.equal(outcomes.every((outcome) => outcome.persistenceFailed !== true), true);

    const diskState = JSON.parse(fs.readFileSync(f.dataFile, 'utf-8')) as {
      security_incidents: Array<{ id: string; endpoint: string }>;
      audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      actor_isolations: Record<string, { active: boolean; strike_count: number }>;
    };
    const incidentIds = new Set(diskState.security_incidents.map((item) => item.id));
    const burstIncidents = diskState.security_incidents.filter((item) => item.endpoint.startsWith('/api/at-159-probe/'));
    const burstAudits = diskState.audit_logs.filter(
      (item) => item.event_type === 'SEC_API_ENUMERATION' && item.resource_id !== null && incidentIds.has(item.resource_id)
    ).filter((item) => {
      const incident = burstIncidents.find((candidate) => candidate.id === item.resource_id);
      return Boolean(incident);
    });

    assert.equal(burstIncidents.length, total, 'every successful burst event must survive the durable commit sequence');
    assert.equal(burstAudits.length, total, 'every burst incident must have exactly one corresponding durable audit');
    assert.equal(new Set(burstAudits.map((item) => item.resource_id)).size, total, 'audits must map one-to-one to incidents');
    assert.equal(diskState.actor_isolations[actorKey]?.active, true, 'threshold isolation must remain committed for the shared actor');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-161: checkpoint restore commit failure is explicitly classified as persistence failure', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const created = f.store.createEcosystemCheckpoint('positive', 'AT-161 durable restore fixture', owner);
    assert.equal(created.ok, true, 'synthetic checkpoint must be durably created before failure injection');
    assert.ok(created.checkpoint);
    const internals = f.store as unknown as {
      state: {
        descendants: Array<{ id: string; version: string }>;
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const beforeDescendants = structuredClone(internals.state.descendants);
    let beforePrimary = Buffer.alloc(0);
    let beforeLastGood = Buffer.alloc(0);
    const originalRename = fs.renameSync;
    let commitFailureArmed = false;
    let injected = false;
    const storeInternals = f.store as unknown as {
      createPreOperationBackup: (...args: unknown[]) => unknown;
    };
    const originalCreateBackup = storeInternals.createPreOperationBackup.bind(f.store);
    storeInternals.createPreOperationBackup = (...args: unknown[]) => {
      const backup = originalCreateBackup(...args);
      assert.ok(backup, 'mandatory pre-operation backup must succeed before injecting the restore commit failure');
      beforePrimary = fs.readFileSync(f.dataFile);
      beforeLastGood = fs.readFileSync(`${f.dataFile}.last-good`);
      commitFailureArmed = true;
      return backup;
    };
    let attempt: ReturnType<typeof f.store.restoreEcosystemCheckpoint>;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
        if (commitFailureArmed && !injected && String(newPath) === f.dataFile) {
          injected = true;
          const error = new Error('Injected checkpoint restore state commit failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
        return originalRename(oldPath, newPath);
      }) as typeof fs.renameSync;
      attempt = f.store.restoreEcosystemCheckpoint(created.checkpoint!.id, owner);
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }

    assert.equal(injected, true, 'restore must reach the injected primary-state commit failure');
    assert.ok(beforePrimary.length > 0, 'post-backup primary baseline must be captured');
    assert.ok(beforeLastGood.length > 0, 'post-backup last-good baseline must be captured');
    assert.equal(attempt!.ok, false);
    assert.equal(attempt!.status_code, 503, 'durable commit failure must not be reported as a business conflict');
    assert.equal(attempt!.persistenceFailed, true, 'restore outcome must explicitly identify failed persistence');
    assert.deepEqual(internals.state.descendants, beforeDescendants, 'failed restore must roll back descendant state');
    assert.equal(
      internals.state.audit_logs.some(
        (entry) => entry.event_type === 'ECOSYSTEM_CHECKPOINT_RESTORED' && entry.resource_id === created.checkpoint!.id
      ),
      false,
      'uncommitted restore audit must not survive rollback'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforePrimary, 'failed restore must preserve primary bytes');
    assert.deepEqual(fs.readFileSync(`${f.dataFile}.last-good`), beforeLastGood, 'failed restore must preserve last-good bytes');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
