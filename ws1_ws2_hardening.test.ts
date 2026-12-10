import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

// Isolate module-level singleton store completely inside os.tmpdir() BEFORE importing store.ts
const singletonSandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-ws12-singleton-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandboxRoot, '.recursive-earth-state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandboxRoot, 'backups');

const { RecursiveEarthStore, mergeHydratedStateSafely } = await import('./server/store.ts');
const { buildRecursiveEarthProjectZip } = await import('./server/projectArchive.ts');
const { sha256Hex } = await import('./server/backupManager.ts');

const PROJECT_ROOT = process.cwd();

function createIsolatedStore(prefix = 're-ws12-case-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataFile = path.join(dir, '.recursive-earth-state.json');
  const backupRoot = path.join(dir, 'backups');
  const instance = new RecursiveEarthStore({ dataFile, backupRoot });
  const owner = instance.listUsersForOwner().find((u) => u.role === 'owner')!;
  const steward = instance.listUsersForOwner().find((u) => u.role === 'steward')!;
  return { dir, dataFile, backupRoot, store: instance, owner, steward };
}

test.after(() => {
  fs.rmSync(singletonSandboxRoot, { recursive: true, force: true });
});

test('WS-1: protected specifications are never placed in public static serving', () => {
  const publicSpecsDir = path.join(PROJECT_ROOT, 'public', 'assets', 'aistudio');
  assert.equal(fs.existsSync(publicSpecsDir), false, 'public/assets/aistudio must not exist');
});

const protectedSpecsDir = path.join(PROJECT_ROOT, 'backups', 'protected-specs', 'aistudio');
test(
  'WS-1: protected specifications are checksum-verified locally or excluded from CI export',
  () => {
    const spec1 = path.join(protectedSpecsDir, 'Paste_November_30__2026_-_4_47PM_604b5e9f');
    const spec2 = path.join(protectedSpecsDir, 'Paste_November_30__2026_-_5_14PM_0d6579b3');
    if (fs.existsSync(protectedSpecsDir)) {
      assert.equal(fs.existsSync(spec1), true, 'first protected original must be present with its exact filename');
      assert.equal(fs.existsSync(spec2), true, 'second protected original must be present with its exact filename');
      assert.equal(
        sha256Hex(fs.readFileSync(spec1)),
        '604b5e9f92b2882578ece5af3caa51279edcafd4e0d25bd30cbadbcc691eea5b'
      );
      assert.equal(
        sha256Hex(fs.readFileSync(spec2)),
        '0d6579b3708496430153d824ee5dd59ff598999681f443cf632b53e4752310bc'
      );
    } else {
      // CI intentionally has no private originals; verify they are not exposed or fabricated into the export.
      assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'public', 'assets', 'aistudio')), false);
      const archive = buildRecursiveEarthProjectZip(PROJECT_ROOT);
      assert.equal(archive.entries.some((entry) => entry.toLowerCase().includes('assets/aistudio')), false);
      assert.equal(archive.entries.some((entry) => entry.toLowerCase().startsWith('backups/protected-specs/')), false);
    }
  }
);

const protectedKeystorePath = path.join(PROJECT_ROOT, 'debug.keystore');
test(
  'WS-1: local debug.keystore is checksum-verified or excluded from CI export',
  () => {
    if (fs.existsSync(protectedKeystorePath)) {
      assert.equal(
        sha256Hex(fs.readFileSync(protectedKeystorePath)),
        'c2c304e9459def3617fe5303bbef168a3a695745cbae655c771e71292102061e',
        'local signing keystore must remain byte-identical'
      );
    } else {
      // CI intentionally has no private signing key; verify no signing key is exported.
      const archive = buildRecursiveEarthProjectZip(PROJECT_ROOT);
      assert.equal(archive.entries.some((entry) => entry.toLowerCase() === 'debug.keystore' || entry.toLowerCase().endsWith('/debug.keystore')), false);
      assert.equal(archive.entries.some((entry) => entry.toLowerCase().endsWith('.keystore')), false);
    }
  }
);

test('WS-1: project ZIP archive excludes keystores, specs, state, backups, and secret env files', () => {
  const archive = buildRecursiveEarthProjectZip(PROJECT_ROOT);
  assert.ok(archive.fileCount > 10, 'Archive should include legitimate project files');
  assert.ok(archive.entries.includes('package.json'));
  assert.ok(archive.entries.includes('server.ts'));
  assert.ok(archive.entries.includes('.env.example'));

  for (const entry of archive.entries) {
    const lower = entry.toLowerCase();
    assert.equal(lower.includes('debug.keystore'), false, `ZIP must exclude debug.keystore: ${entry}`);
    assert.equal(lower.endsWith('.keystore'), false, `ZIP must exclude *.keystore: ${entry}`);
    assert.equal(lower.endsWith('.pem'), false, `ZIP must exclude *.pem: ${entry}`);
    assert.equal(lower.endsWith('.key'), false, `ZIP must exclude *.key: ${entry}`);
    assert.equal(lower.includes('assets/aistudio'), false, `ZIP must exclude aistudio specs: ${entry}`);
    assert.equal(lower.startsWith('backups/'), false, `ZIP must exclude backups/: ${entry}`);
    assert.equal(lower.includes('.recursive-earth-state'), false, `ZIP must exclude state files: ${entry}`);
    assert.equal(lower.endsWith('.rebackup.json'), false, `ZIP must exclude rebackup files: ${entry}`);
    assert.equal(lower === '.env' || lower.startsWith('.env.local'), false, `ZIP must exclude secret env files: ${entry}`);
  }
});

test('WS-2.1: checkpoint restoration refuses silent loss of post-checkpoint descendants or newer versions and supports safe force restore with displaced archival', () => {
  const { dir, store, owner, steward } = createIsolatedStore('re-ws2-cp-');
  try {
    const baseDescRes = store.createDescendant(
      {
        name: 'Lineage Anchor Alpha',
        purpose: 'Anchor descendant before checkpoint',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        parent_descendant_id: null,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Node Test Runtime',
        modules: ['LineageGuard'],
      },
      owner
    );
    assert.equal(baseDescRes.ok, true);
    const alpha = baseDescRes.descendant!;

    const cpRes = store.createEcosystemCheckpoint('positive', 'Before Alpha Evolution', owner);
    assert.equal(cpRes.ok, true);
    const cp = cpRes.checkpoint!;
    assert.ok(typeof cp.sync_revision === 'number' && cp.sync_revision >= 1);

    // Post-checkpoint changes: evolve Alpha to 2.0.0 AND create child Beta
    const evolveRes = store.evolveDescendantVersion(
      alpha.id,
      { new_version: '2.0.0', changelog: 'Post-checkpoint major upgrade' },
      owner
    );
    assert.equal(evolveRes.ok, true);

    const betaRes = store.createDescendant(
      {
        name: 'Post-Checkpoint Beta',
        purpose: 'Created after checkpoint',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        parent_descendant_id: alpha.id,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Node Test Runtime',
        modules: ['ChildModule'],
      },
      owner
    );
    assert.equal(betaRes.ok, true);
    const beta = betaRes.descendant!;
    store.updateCreationLifecycle(beta.id, 'pause', owner);

    // Non-owner always denied
    const nonOwnerAttempt = store.restoreEcosystemCheckpoint(cp.id, steward);
    assert.equal(nonOwnerAttempt.ok, false);
    assert.equal(nonOwnerAttempt.status_code, 403);

    // Default restore REFUSES due to post-checkpoint Beta and Alpha v2.0.0 downgrade
    const refused = store.restoreEcosystemCheckpoint(cp.id, owner);
    assert.equal(refused.ok, false);
    assert.equal(refused.status_code, 409);
    assert.ok(refused.conflict_report);
    assert.ok(refused.conflict_report.post_checkpoint_descendant_ids.includes(beta.id));
    assert.ok(refused.conflict_report.downgraded_descendant_ids.includes(alpha.id));
    assert.equal(store.getDescendantById(alpha.id)?.version, '2.0.0');
    assert.ok(store.getDescendantById(beta.id));

    // Force without exact confirmation phrase is rejected
    const badPhrase = store.restoreEcosystemCheckpoint(cp.id, owner, {
      force: true,
      confirm_phrase: 'FORCE',
    });
    assert.equal(badPhrase.ok, false);
    assert.equal(badPhrase.status_code, 400);

    const revBeforeForce = store.getCurrentDescendantSyncRevision();

    // Valid Founder-authorized force restore archives displaced records, preserves UCRE/overrides/wallets, increments sync_revision
    const forced = store.restoreEcosystemCheckpoint(cp.id, owner, {
      force: true,
      confirm_phrase: 'CONFIRM FORCE CHECKPOINT RESTORE',
    });
    assert.equal(forced.ok, true);
    assert.ok(forced.displaced_archive);
    assert.ok(forced.displaced_archive.displaced_descendants_count >= 2);
    assert.equal(
      store.getCurrentDescendantSyncRevision(),
      revBeforeForce + 1,
      'sync_revisions.descendants must increment on restore'
    );

    const displacedArchivePath = path.join(
      dir,
      'backups',
      'displaced-checkpoints',
      forced.displaced_archive.archive_filename
    );
    assert.equal(fs.existsSync(displacedArchivePath), true);
    const parsedDisplaced = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(displacedArchivePath)).toString('utf-8')
    ) as { displaced_descendants: Array<{ id: string }> };
    assert.ok(parsedDisplaced.displaced_descendants.some((d) => d.id === beta.id));

    // Linked UCRE DNA, creation overrides, and RECOIN wallets remain preserved
    const ucreIds = new Set(store.listUcreRecords(owner).map((u) => u.creation_id));
    assert.ok(ucreIds.has(alpha.id));
    assert.ok(ucreIds.has(beta.id), 'Post-checkpoint UCRE record preserved for audit/lineage recovery');
    const walletIds = new Set(store.getEconomyOverview(owner).wallets.map((w) => w.id));
    assert.ok(walletIds.has(`wallet-desc-${alpha.id}`));
    assert.ok(walletIds.has(`wallet-desc-${beta.id}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.1b: checkpoint hash binds declared scope, component lists, and summary metadata', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-cp-metadata-');
  try {
    const created = store.createEcosystemCheckpoint('positive', 'Metadata Integrity Baseline', owner);
    assert.equal(created.ok, true);
    const cp = created.checkpoint!;
    assert.equal(cp.snapshot_hash_version, 2);
    assert.equal(store.restoreEcosystemCheckpoint(cp.id, owner).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.1c: tampered checkpoint scope metadata is rejected before backup or state mutation', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-cp-scope-tamper-');
  try {
    const created = store.createEcosystemCheckpoint('positive', 'Scope Tamper Baseline', owner);
    assert.equal(created.ok, true);
    const cp = created.checkpoint!;
    cp.excluded_components = ['descendants'];
    const before = store.getBackupStatusSnapshot().backups.length;
    const result = store.restoreEcosystemCheckpoint(cp.id, owner);
    assert.equal(result.ok, false);
    assert.equal(result.status_code, 409);
    assert.match(result.error || '', /integrity could not be verified/i);
    assert.equal(store.getBackupStatusSnapshot().backups.length, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.1d: tampered checkpoint summary metadata invalidates the v2 hash', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-cp-summary-tamper-');
  try {
    const created = store.createEcosystemCheckpoint('positive', 'Summary Baseline', owner);
    assert.equal(created.ok, true);
    const cp = created.checkpoint!;
    cp.snapshot_summary = { ...cp.snapshot_summary, channels_count: cp.snapshot_summary.channels_count + 1 };
    const result = store.restoreEcosystemCheckpoint(cp.id, owner);
    assert.equal(result.ok, false);
    assert.equal(result.status_code, 409);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.1e: checkpoint creation preserves history beyond the former 30-checkpoint cap', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-cp-retention-');
  try {
    const internal = store as unknown as { state: { ecosystem_checkpoints: unknown[] } };
    internal.state.ecosystem_checkpoints = Array.from({ length: 30 }, (_, index) => ({
      id: `historical-checkpoint-${index}`,
      label: `Historical checkpoint ${index}`,
    }));
    const created = store.createEcosystemCheckpoint('positive', 'Thirty-First Checkpoint', owner);
    assert.equal(created.ok, true);
    assert.equal(internal.state.ecosystem_checkpoints.length, 31);
    assert.ok(
      internal.state.ecosystem_checkpoints.some(
        (item) => (item as { id: string }).id === 'historical-checkpoint-0',
      ),
      'oldest checkpoint must remain present and unchanged',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.1f: checkpoint restore detects version-history changes beyond version and timestamp', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-cp-history-fingerprint-');
  try {
    const created = store.createDescendant(
      {
        name: 'History Fingerprint Anchor',
        purpose: 'Exercise complete version-history conflict comparison',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        parent_descendant_id: null,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Node Test Runtime',
        modules: ['HistoryFingerprint'],
      },
      owner
    );
    assert.equal(created.ok, true);
    const descendant = created.descendant!;
    const snapshot = store.createEcosystemCheckpoint('positive', 'Before History Metadata Change', owner);
    assert.equal(snapshot.ok, true);
    const checkpointDescendant = snapshot.checkpoint!.descendant_snapshots.find((item) => item.id === descendant.id)!;
    const internal = store as unknown as {
      state: {
        descendants: Array<{
          id: string;
          updated_at: string;
          version_history: Array<{ version: string; changelog: string; released_at: string; released_by: string }>;
        }>;
      };
    };
    const live = internal.state.descendants.find((item) => item.id === descendant.id)!;
    assert.ok(live.version_history.length > 0);
    live.version_history[0].changelog = 'Changed changelog while preserving version and release timestamp';
    live.updated_at = checkpointDescendant.updated_at;

    const result = store.restoreEcosystemCheckpoint(snapshot.checkpoint!.id, owner);
    assert.equal(result.ok, false);
    assert.equal(result.status_code, 409);
    assert.ok(result.conflict_report?.downgraded_descendant_ids.includes(descendant.id));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.2: Supabase hydration rejects stale remote overwrites, preserves divergent branches for Founder review, and fast-forwards strictly newer histories', () => {
  const { dir, dataFile, store, owner } = createIsolatedStore('re-ws2-hydrate-');
  try {
    const createdNeg = store.createDescendant(
      {
        name: 'ViperShield Edge Stress Node',
        purpose: 'Negative test descendant for hydration verification',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'negative',
        parent_descendant_id: null,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Sandbox Runtime',
        modules: ['ChaosGuard'],
      },
      owner
    );
    assert.equal(createdNeg.ok, true);

    const localRaw = JSON.parse(fs.readFileSync(dataFile, 'utf-8')) as Record<string, unknown>;
    const localDescendants = localRaw.descendants as Array<Record<string, unknown>>;
    const negDesc = localDescendants.find((d) => d.id === createdNeg.descendant!.id)!;
    const posDesc = localDescendants.find((d) => (d.ecosystem_face || 'positive') === 'positive')!;

    // Local descendant evolved to v2.0.0 with newer timestamp
    negDesc.version = '2.0.0';
    negDesc.updated_at = '2026-12-03T10:00:00.000Z';
    (negDesc.version_history as Array<Record<string, unknown>>).unshift({
      version: '2.0.0',
      changelog: 'Local negative hardening',
      released_at: '2026-12-03T10:00:00.000Z',
      released_by: 'owner@recursive.earth',
    });

    // Divergent local entry on posDesc
    posDesc.version = '2.1.0-local';
    posDesc.updated_at = '2026-12-03T09:00:00.000Z';
    (posDesc.version_history as Array<Record<string, unknown>>).unshift({
      version: '2.1.0-local',
      changelog: 'Local branch evolution',
      released_at: '2026-12-03T09:00:00.000Z',
      released_by: 'owner@recursive.earth',
    });

    const localPolicies = localRaw.policies as Record<string, unknown>;
    localPolicies.updated_at = '2026-12-03T11:00:00.000Z';
    localPolicies.allow_new_descendants = false;
    localPolicies.allow_will_assistant = false;

    const remoteStaleNeg = JSON.parse(JSON.stringify(negDesc)) as Record<string, unknown>;
    delete remoteStaleNeg.ecosystem_face; // Simulate SQL table projection omitting ecosystem_face
    remoteStaleNeg.version = '1.0.0';
    remoteStaleNeg.updated_at = '2026-12-01T00:00:00.000Z';
    remoteStaleNeg.version_history = (remoteStaleNeg.version_history as Array<Record<string, unknown>>).slice(1);

    const remoteDivergentPos = JSON.parse(JSON.stringify(posDesc)) as Record<string, unknown>;
    delete remoteDivergentPos.ecosystem_face;
    remoteDivergentPos.version = '2.2.0-remote';
    remoteDivergentPos.updated_at = '2026-12-03T12:00:00.000Z';
    // Replace local unique version entry with remote unique version entry -> divergent history!
    remoteDivergentPos.version_history = [
      {
        version: '2.2.0-remote',
        changelog: 'Remote divergent change',
        released_at: '2026-12-03T12:00:00.000Z',
        released_by: 'remote@recursive.earth',
      },
      ...(remoteDivergentPos.version_history as Array<Record<string, unknown>>).slice(1),
    ];

    const ownerUser = (localRaw.users as Array<Record<string, unknown>>).find((u) => u.role === 'owner')!;
    const remoteDemotedOwner = { ...ownerUser, role: 'restricted', updated_at: '2026-12-03T12:00:00.000Z' };

    const stalePolicies: Record<string, unknown> = {
      ...localPolicies,
      allow_new_descendants: true,
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    delete stalePolicies.allow_will_assistant;

    const mergeResult = mergeHydratedStateSafely(localRaw as never, {
      profiles: [remoteDemotedOwner as never],
      policies: stalePolicies as never,
      sectors: [],
      descendants: [remoteStaleNeg as never, remoteDivergentPos as never],
      reCases: [],
      quantumExperiments: [],
      afekayeSessions: [],
      auditLogs: [],
    });

    // Stale negative remote must be rejected; local v2.0.0 & negative face preserved
    const mergedNeg = mergeResult.nextState.descendants.find((d) => d.id === negDesc.id)!;
    assert.equal(mergedNeg.version, '2.0.0');
    assert.equal(mergedNeg.ecosystem_face, 'negative');

    // Divergent positive branch must keep local active AND preserve both snapshots in sync_conflicts
    const mergedPos = mergeResult.nextState.descendants.find((d) => d.id === posDesc.id)!;
    assert.equal(mergedPos.version, '2.1.0-local');
    const divConflict = (mergeResult.nextState.sync_conflicts || []).find(
      (c) => c.entity_id === posDesc.id && c.conflict_kind === 'divergent_branch_preserved'
    );
    assert.ok(divConflict, 'Divergent branch conflict record must exist');
    assert.ok(divConflict.local_snapshot);
    assert.ok(divConflict.remote_snapshot);

    // Owner role & newer local policy cannot be overwritten by remote
    assert.equal(
      mergeResult.nextState.users.find((u) => u.id === ownerUser.id)?.role,
      'owner'
    );
    assert.equal(mergeResult.nextState.policies.allow_new_descendants, false);
    assert.equal(mergeResult.nextState.policies.allow_will_assistant, false);

    // Strictly newer fast-forward remote DOES merge and keeps ecosystem_face + optional policy flags
    const ffRemoteNeg = JSON.parse(JSON.stringify(mergedNeg)) as Record<string, unknown>;
    delete ffRemoteNeg.ecosystem_face;
    ffRemoteNeg.version = '3.0.0';
    ffRemoteNeg.updated_at = '2026-12-04T00:00:00.000Z';
    (ffRemoteNeg.version_history as Array<Record<string, unknown>>).unshift({
      version: '3.0.0',
      changelog: 'Fast-forward remote upgrade',
      released_at: '2026-12-04T00:00:00.000Z',
      released_by: 'owner@recursive.earth',
    });
    const ffPolicies: Record<string, unknown> = {
      ...localPolicies,
      allow_new_descendants: true,
      updated_at: '2026-12-04T00:00:00.000Z',
    };
    delete ffPolicies.allow_will_assistant;

    const ffResult = mergeHydratedStateSafely(mergeResult.nextState as never, {
      profiles: [],
      policies: ffPolicies as never,
      sectors: [],
      descendants: [ffRemoteNeg as never],
      reCases: [],
      quantumExperiments: [],
      afekayeSessions: [],
      auditLogs: [],
    });
    const ffNeg = ffResult.nextState.descendants.find((d) => d.id === negDesc.id)!;
    assert.equal(ffNeg.version, '3.0.0');
    assert.equal(ffNeg.ecosystem_face, 'negative');
    assert.equal(ffResult.nextState.policies.allow_new_descendants, true);
    assert.equal(ffResult.nextState.policies.allow_will_assistant, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.3: offline reconciliation enforces tx idempotency across restarts, detects revision conflicts, and prevents silent loss on persistence failure', () => {
  const { dir, dataFile, backupRoot, store, owner } = createIsolatedStore('re-ws2-offline-');
  try {
    const startRev = store.getCurrentDescendantSyncRevision();
    const txId = `tx-${crypto.randomUUID()}`;
    const first = store.reconcileOfflineMutations(
      [
        {
          id: 'mut-1',
          transaction_id: txId,
          base_revision: startRev,
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Offline Resilient Node', purpose: 'Test offline sync', ecosystem_face: 'positive' },
          created_at: new Date().toISOString(),
          label: 'Create Offline Resilient Node',
        },
      ],
      owner
    );
    assert.equal(first.results.length, 1);
    assert.equal(first.results[0].status, 'applied');
    assert.equal(first.current_revision, startRev + 1);

    // Replay same txId immediately & after store reload from disk
    const replay = store.reconcileOfflineMutations(
      [
        {
          id: 'mut-1-replay',
          transaction_id: txId,
          base_revision: startRev,
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Offline Resilient Node', purpose: 'Test offline sync', ecosystem_face: 'positive' },
          created_at: new Date().toISOString(),
          label: 'Replay',
        },
      ],
      owner
    );
    assert.equal(replay.results[0].status, 'already_applied_idempotent');

    const reloadedStore = new RecursiveEarthStore({ dataFile, backupRoot });
    const replayAfterRestart = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-1-restart',
          transaction_id: txId,
          base_revision: startRev,
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Offline Resilient Node', purpose: 'Test offline sync', ecosystem_face: 'positive' },
          created_at: new Date().toISOString(),
          label: 'Replay after restart',
        },
      ],
      owner
    );
    assert.equal(replayAfterRestart.results[0].status, 'already_applied_idempotent');

    const changedPayloadReplay = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-1-changed-payload',
          transaction_id: txId,
          base_revision: startRev,
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Different payload under same transaction ID', purpose: 'Test offline sync', ecosystem_face: 'positive' },
          created_at: new Date().toISOString(),
          label: 'Changed payload replay',
        },
      ],
      owner
    );
    assert.equal(changedPayloadReplay.results[0].status, 'conflict_review');

    // Stale base_revision returns conflict_review
    const conflictOut = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-stale',
          transaction_id: `tx-${crypto.randomUUID()}`,
          base_revision: startRev,
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Stale Queue Node' },
          created_at: new Date().toISOString(),
          label: 'Stale',
        },
      ],
      owner
    );
    assert.equal(conflictOut.results[0].status, 'conflict_review');

    // Simulate persistence write failure (blocked-on-corruption or disk failure): MUST NOT return applied or lose mutation
    const countBeforeError = reloadedStore.listDescendantsForUser(owner).length;
    (reloadedStore as unknown as { persistenceBlockedOnCorruption: boolean }).persistenceBlockedOnCorruption = true;
    const blockedOut = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-blocked',
          transaction_id: `tx-${crypto.randomUUID()}`,
          base_revision: reloadedStore.getCurrentDescendantSyncRevision(),
          endpoint: '/api/descendants',
          method: 'POST',
          payload: { name: 'Should Retain In Queue' },
          created_at: new Date().toISOString(),
          label: 'Blocked',
        },
      ],
      owner
    );
    assert.equal(blockedOut.results[0].status, 'error');
    assert.equal(reloadedStore.listDescendantsForUser(owner).length, countBeforeError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.3: offline queued descendant evolution is replayed through the server authorization path', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-offline-evolve-');
  try {
    const created = store.createDescendant(
      {
        name: 'Offline Evolution Anchor',
        purpose: 'Verify offline version evolution replay.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        parent_descendant_id: null,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: false,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Offline-First Web + Node Sync',
        modules: ['OfflineQueue', 'PolicyGuard'],
      },
      owner
    );
    assert.equal(created.ok, true);
    assert.ok(created.descendant);

    const baseRevision = store.getCurrentDescendantSyncRevision();
    const reconciled = store.reconcileOfflineMutations(
      [
        {
          id: 'mut-offline-evolve',
          transaction_id: `tx-${crypto.randomUUID()}`,
          base_revision: baseRevision,
          endpoint: `/api/descendants/${created.descendant!.id}/evolve`,
          method: 'POST',
          payload: { new_version: '2.0.0', changelog: 'Queued while offline.' },
          created_at: new Date().toISOString(),
          label: 'Evolve Offline Evolution Anchor',
        },
      ],
      owner
    );

    assert.equal(reconciled.results[0].status, 'applied');
    const evolved = store.listDescendantsForUser(owner).find((item) => item.id === created.descendant!.id);
    assert.equal(evolved?.version, '2.0.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.3: a queued batch accepts sequential mutations sharing one base revision', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-offline-batch-');
  try {
    const created = store.createDescendant(
      {
        name: 'Offline Batch Evolution Anchor',
        purpose: 'Verify multiple queued evolutions from one offline revision.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        parent_descendant_id: null,
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: false,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: [],
        runtime: 'Offline-First Web + Node Sync',
        modules: ['OfflineQueue', 'PolicyGuard'],
      },
      owner
    );
    assert.equal(created.ok, true);
    assert.ok(created.descendant);

    const baseRevision = store.getCurrentDescendantSyncRevision();
    const endpoint = `/api/descendants/${created.descendant!.id}/evolve`;
    const reconciled = store.reconcileOfflineMutations(
      [
        {
          id: 'mut-offline-batch-1',
          transaction_id: 'tx-offline-batch-1',
          base_revision: baseRevision,
          endpoint,
          method: 'POST',
          payload: { new_version: '2.0.0', changelog: 'First queued evolution.' },
          created_at: '2026-01-01T00:00:01.000Z',
          label: 'First queued evolution',
        },
        {
          id: 'mut-offline-batch-2',
          transaction_id: 'tx-offline-batch-2',
          base_revision: baseRevision,
          endpoint,
          method: 'POST',
          payload: { new_version: '3.0.0', changelog: 'Second queued evolution.' },
          created_at: '2026-01-01T00:00:02.000Z',
          label: 'Second queued evolution',
        },
      ],
      owner
    );

    assert.deepEqual(reconciled.results.map((result) => result.status), ['applied', 'applied']);
    assert.equal(reconciled.current_revision, baseRevision + 2);
    const evolved = store.listDescendantsForUser(owner).find((item) => item.id === created.descendant!.id);
    assert.equal(evolved?.version, '3.0.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.4 & Stage 1A-2: audit history archives overflow non-destructively, never truncates if archive write fails, and preserves encrypted restore round-trip', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-audit-');
  try {
    // Generate > 505 audit events
    for (let i = 0; i < 515; i++) {
      store.recordAudit({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'WS2_TEST_AUDIT',
        severity: 'info',
        resource_type: 'test',
        resource_id: `item-${i}`,
        outcome: 'recorded',
        details: `Audit continuity entry #${i}`,
      });
    }

    const archiveRes = store.listArchivedAuditLogs(owner, 500);
    assert.equal(archiveRes.ok, true);
    assert.ok(archiveRes.status);
    assert.ok(archiveRes.status.active_log_count <= 500);
    assert.ok(
      archiveRes.status.archived_entries_total >= 15,
      `Expected >= 15 archived audit entries, got ${archiveRes.status.archived_entries_total}`
    );
    assert.ok((archiveRes.entries || []).length >= 15);
    assert.equal(archiveRes.status.last_archive_error, null);

    // Stage 1A-2 encrypted export -> preview -> confirm restore regression check
    const passphrase = 'Founder-Recovery-Passphrase-9942!';
    const exported = store.exportEncryptedBackup(owner, passphrase);
    assert.equal(exported.ok, true);
    assert.ok(exported.bundle);

    const preview = store.previewEncryptedBackupImport(owner, exported.bundle, passphrase);
    assert.equal(preview.ok, true);
    assert.ok(preview.preview?.verification.valid_and_recoverable);

    const restored = store.confirmEncryptedBackupRestore({
      stageId: preview.preview!.stage_id,
      confirmPhrase: 'CONFIRM RESTORE LIVE STATE',
      expectedBackupId: preview.preview!.backup_id,
      owner,
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.result?.verified_post_restore, true);
    const restoreAuditTypes = store.listAuditLogs(owner).map((entry) => entry.event_type);
    assert.ok(restoreAuditTypes.includes('BACKUP_RESTORE_APPROVED'));
    assert.ok(restoreAuditTypes.includes('BACKUP_RESTORE_COMPLETED'));
    assert.equal(fs.existsSync(path.join(dir, '.recursive-earth-state.json.last-good')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Separate isolated store where audit-archive path is blocked by a regular file -> archival fails safely WITHOUT truncating!
  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 're-ws2-audit-fail-'));
  try {
    const failBackupRoot = path.join(failDir, 'backups');
    fs.mkdirSync(failBackupRoot, { recursive: true });
    // Create a blocking file at backups/audit-archive so mkdir/write fails
    fs.writeFileSync(path.join(failBackupRoot, 'audit-archive'), 'blocking-file', 'utf-8');

    const failStore = new RecursiveEarthStore({
      dataFile: path.join(failDir, '.recursive-earth-state.json'),
      backupRoot: failBackupRoot,
    });
    const failOwner = failStore.listUsersForOwner().find((u) => u.role === 'owner')!;
    for (let i = 0; i < 510; i++) {
      failStore.recordAudit({
        actor_id: failOwner.id,
        actor_email: failOwner.email,
        event_type: 'WS2_TEST_AUDIT_FAIL',
        severity: 'info',
        resource_type: 'test',
        resource_id: `fail-${i}`,
        outcome: 'recorded',
        details: `No silent truncation entry #${i}`,
      });
    }
    const status = failStore.getAuditArchiveStatus();
    assert.ok(status.last_archive_error, 'Archive failure must be surfaced in status');
    assert.ok(
      status.active_log_count >= 510,
      `Audit entries must NOT be silently truncated when archive write fails (got ${status.active_log_count})`
    );
  } finally {
    fs.rmSync(failDir, { recursive: true, force: true });
  }
});

test('Stage 1A-2: malformed encrypted-backup KDF and nonce fields are rejected safely', () => {
  const { store, owner } = createIsolatedStore('re-ws1a2-kdf-');
  const passphrase = 'Validated-Recovery-Passphrase-8842!';
  const exported = store.exportEncryptedBackup(owner, passphrase);
  assert.equal(exported.ok, true);
  assert.ok(exported.bundle);

  const invalidCases: Array<{
    name: string;
    mutate: (candidate: any) => void;
  }> = [
    { name: 'non-power-of-two N', mutate: (candidate) => { candidate.crypto.kdf_params.N = 20000; } },
    { name: 'fractional N', mutate: (candidate) => { candidate.crypto.kdf_params.N = 32768.5; } },
    { name: 'fractional r', mutate: (candidate) => { candidate.crypto.kdf_params.r = 8.5; } },
    { name: 'fractional p', mutate: (candidate) => { candidate.crypto.kdf_params.p = 1.5; } },
    { name: 'invalid salt length', mutate: (candidate) => { candidate.crypto.salt_hex = 'abcd'; } },
    { name: 'invalid IV length', mutate: (candidate) => { candidate.crypto.iv_hex = 'abcd'; } },
    { name: 'invalid authentication-tag length', mutate: (candidate) => { candidate.crypto.auth_tag_hex = 'abcd'; } },
  ];

  for (const invalidCase of invalidCases) {
    const candidate = JSON.parse(JSON.stringify(exported.bundle));
    invalidCase.mutate(candidate);
    assert.doesNotThrow(() => {
      const result = store.previewEncryptedBackupImport(owner, candidate, passphrase);
      assert.equal(result.ok, false, `${invalidCase.name} must be rejected`);
    }, `${invalidCase.name} must return a structured rejection, not throw`);
  }

  const validPreview = store.previewEncryptedBackupImport(owner, exported.bundle, passphrase);
  assert.equal(validPreview.ok, true, 'existing valid backup parameters must remain import-compatible');
  assert.ok(validPreview.preview?.verification.valid_and_recoverable);
});

test('Stage 1A-2: encrypted restore rollback restores exact original files and verifies both hashes', () => {
  const storeSource = fs.readFileSync(path.join(PROJECT_ROOT, 'server/store.ts'), 'utf8');
  const start = storeSource.indexOf('public confirmEncryptedBackupRestore(');
  const end = storeSource.indexOf('\nexport const store =', start);
  assert.ok(start >= 0 && end > start, 'Encrypted restore implementation must exist');
  const restore = storeSource.slice(start, end);
  assert.match(restore, /previousPrimaryRaw/);
  assert.match(restore, /previousLastGoodRaw/);
  assert.match(restore, /previousPrimarySha256/);
  assert.match(restore, /previousLastGoodSha256/);
  assert.match(restore, /atomicWriteFile\(this\.dataFile, previousPrimaryRaw\)/);
  assert.match(restore, /atomicWriteFile\(this\.lastGoodFile, previousLastGoodRaw\)/);
  assert.match(restore, /if \(rollbackVerified\)[\s\S]*?this\.persistenceBlockedOnCorruption = previousBlockedFlag/);
  assert.doesNotMatch(restore, /persistToDisk\(previousState/);
  assert.match(restore, /BACKUP_RESTORE_APPROVED/);
  assert.match(restore, /previousState\.audit_logs = JSON\.parse/);
});


test('Stage 1A-2: injected last-good promotion failure restores exact pre-restore bytes', () => {
  const { dir, dataFile, store, owner } = createIsolatedStore('re-ws2-rollback-injection-');
  const lastGoodFile = `${dataFile}.last-good`;
  try {
    const passphrase = 'Rollback-Injection-Passphrase-8841!';
    const exported = store.exportEncryptedBackup(owner, passphrase);
    assert.equal(exported.ok, true);
    assert.ok(exported.bundle);

    const sectorId = store.listSectorsForUser(owner)[0]?.id;
    assert.ok(sectorId, 'seeded sector is required for isolated rollback test');
    const added = store.createDescendant({
      name: 'State Added After Backup',
      purpose: 'Ensures rollback restores the state that existed immediately before the failed restore.',
      sector_id: sectorId,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'isolated-rollback-test',
      modules: ['RollbackInjection'],
    }, owner);
    assert.equal(added.ok, true);

    const preview = store.previewEncryptedBackupImport(owner, exported.bundle, passphrase);
    assert.equal(preview.ok, true);
    assert.ok(preview.preview?.verification.valid_and_recoverable);

    // Snapshot after preview, immediately before confirmation mutates live state.
    const originalPrimary = fs.readFileSync(dataFile, 'utf8');
    const originalLastGood = fs.readFileSync(lastGoodFile, 'utf8');

    type PersistHook = (
      targetState?: unknown,
      options?: { skipLastGood?: boolean; allowRestoreCommit?: boolean }
    ) => void;
    const internalStore = store as unknown as { persistToDisk: PersistHook };
    const originalPersistToDisk = internalStore.persistToDisk;
    let injectedFailure = false;
    internalStore.persistToDisk = function (targetState, options) {
      originalPersistToDisk.call(store, targetState, options);
      if (options?.skipLastGood && !injectedFailure) {
        injectedFailure = true;
        throw new Error('Injected failure after primary write and before .last-good promotion.');
      }
    };

    const restored = store.confirmEncryptedBackupRestore({
      stageId: preview.preview!.stage_id,
      confirmPhrase: 'CONFIRM RESTORE LIVE STATE',
      expectedBackupId: preview.preview!.backup_id,
      owner,
    });

    assert.equal(injectedFailure, true, 'failure must be injected after the primary candidate is written');
    assert.equal(restored.ok, false, 'restore must report failure when the post-primary commit phase fails');
    assert.equal(fs.readFileSync(dataFile, 'utf8'), originalPrimary, 'primary bytes must be restored exactly');
    assert.equal(fs.readFileSync(lastGoodFile, 'utf8'), originalLastGood, '.last-good bytes must be restored exactly');
    assert.ok(
      store.listDescendantsForUser(owner).some((desc) => desc.name === 'State Added After Backup'),
      'in-memory state must return to the pre-restore state'
    );
    assert.equal(
      (store as unknown as { persistenceBlockedOnCorruption: boolean }).persistenceBlockedOnCorruption,
      false,
      'verified rollback must restore the previous persistence-blocked flag'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
