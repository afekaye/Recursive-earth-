import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store.ts';
import type {
  AfekayeSession,
  QuantumExperimentRecord,
  ReverseEngineeringCase,
  UserPermissions,
} from '../src/types/recursiveEarth.ts';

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


test('AT-123: Atomic Earth project creation rolls back linked project, digital twin, UCRE and success audit together', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((entry) => entry.role === 'owner')!;
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeProjects = structuredClone(internals.state.atomic_projects || []);
    const beforeTwins = structuredClone(internals.state.digital_twins || []);
    const beforeUcre = structuredClone(internals.state.ucre_records || []);
    const attempt = withPrimaryRenameFailure(f.dataFile, () => f.store.createAtomicProject({
      title: 'AT-123 synthetic atomic project',
      scale_level: 'human',
      epistemic_status: 'simulation',
      atomic_model_summary: 'Synthetic failure-injection fixture only.',
      materials_spec: ['synthetic material'],
      safety_constraints: ['simulation only'],
      machine_name: 'AT-123 synthetic machine',
      bom_items: ['synthetic component'],
      manufacturing_plan: 'Synthetic plan; no physical manufacturing.',
      cnc_or_instruction_program: 'SIMULATION_ONLY',
    }, owner));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.deepEqual(internals.state.atomic_projects || [], beforeProjects);
    assert.deepEqual(internals.state.digital_twins || [], beforeTwins);
    assert.deepEqual(internals.state.ucre_records || [], beforeUcre);
    assert.equal(
      (internals.state.audit_logs as Array<{ event_type: string; resource_id?: string }>).some(
        (entry) => entry.event_type === 'ATOMIC_PROJECT_CREATED' && entry.resource_id === attempt.result.project.id
      ),
      false,
      'uncommitted project success audit must not survive rollback'
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-124: Atomic Earth lifecycle failure restores project, UCRE and digital-twin progression as one unit', () => {
  const f = fixture();
  try {
    const owner = f.store.listUsersForOwner().find((entry) => entry.role === 'owner')!;
    const created = f.store.createAtomicProject({
      title: 'AT-124 synthetic lifecycle project',
      scale_level: 'human',
      epistemic_status: 'simulation',
      atomic_model_summary: 'Synthetic lifecycle failure-injection fixture only.',
      materials_spec: ['synthetic material'],
      safety_constraints: ['simulation only'],
      machine_name: 'AT-124 synthetic machine',
      bom_items: ['synthetic component'],
      manufacturing_plan: 'Synthetic plan; no physical manufacturing.',
      cnc_or_instruction_program: 'SIMULATION_ONLY',
    }, owner);
    assert.equal(created.ok, true);
    const internals = f.store as unknown as { state: Record<string, unknown> };
    const beforeDisk = fs.readFileSync(f.dataFile);
    const beforeProject = structuredClone(
      (internals.state.atomic_projects as Array<{ id: string }>).find((entry) => entry.id === created.project.id)
    );
    const beforeTwin = structuredClone(
      (internals.state.digital_twins as Array<{ id: string }>).find((entry) => entry.id === created.twin.id)
    );
    const beforeUcre = structuredClone(
      (internals.state.ucre_records as Array<{ id: string }>).find((entry) => entry.id === created.ucre.id)
    );
    const attempt = withPrimaryRenameFailure(f.dataFile, () =>
      f.store.advanceAtomicLifecycle(created.project.id, 'simulated', owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assert.deepEqual(
      (internals.state.atomic_projects as Array<{ id: string }>).find((entry) => entry.id === created.project.id),
      beforeProject
    );
    assert.deepEqual(
      (internals.state.digital_twins as Array<{ id: string }>).find((entry) => entry.id === created.twin.id),
      beforeTwin
    );
    assert.deepEqual(
      (internals.state.ucre_records as Array<{ id: string }>).find((entry) => entry.id === created.ucre.id),
      beforeUcre
    );
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
