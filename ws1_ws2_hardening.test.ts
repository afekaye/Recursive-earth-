import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createSupabaseSessionId } from './server/supabaseSync.ts';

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

function assertGitDoesNotTrack(relativePath: string): void {
  assert.throws(
    () => execFileSync('git', ['ls-files', '--error-unmatch', '--', relativePath], {
      cwd: PROJECT_ROOT,
      stdio: 'ignore',
    }),
    `Sensitive local asset must not be tracked by Git: ${relativePath}`
  );
}

const protectedSpecsDir = path.join(PROJECT_ROOT, 'backups', 'protected-specs', 'aistudio');
test('WS-1: protected specification backups retain their integrity without entering Git', () => {
  const specNames = [
    'Paste_November_30__2026_-_4_47PM_604b5e9f',
    'Paste_November_30__2026_-_5_14PM_0d6579b3',
  ];
  const expectedHashes = [
    '604b5e9f92b2882578ece5af3caa51279edcafd4e0d25bd30cbadbcc691eea5b',
    '0d6579b3708496430153d824ee5dd59ff598999681f443cf632b53e4752310bc',
  ];

  for (let i = 0; i < specNames.length; i++) {
    const relativePath = path.posix.join('backups', 'protected-specs', 'aistudio', specNames[i]);
    const absolutePath = path.join(PROJECT_ROOT, ...relativePath.split('/'));
    if (fs.existsSync(absolutePath)) {
      assert.equal(
        sha256Hex(fs.readFileSync(absolutePath)),
        expectedHashes[i],
        `Local protected specification has changed unexpectedly: ${relativePath}`
      );
    } else {
      // CI intentionally has no copy of the private local backup. Verify that the
      // expected asset is not tracked rather than silently skipping the test.
      assertGitDoesNotTrack(relativePath);
    }
  }
});

const protectedKeystorePath = path.join(PROJECT_ROOT, 'debug.keystore');
test('WS-1: local debug.keystore retains its expected hash and is never tracked', () => {
  const relativePath = 'debug.keystore';
  if (fs.existsSync(protectedKeystorePath)) {
    assert.equal(
      sha256Hex(fs.readFileSync(protectedKeystorePath)),
      'c2c304e9459def3617fe5303bbef168a3a695745cbae655c771e71292102061e',
      'Local signing keystore must remain byte-for-byte intact'
    );
  } else {
    // The signing key is intentionally supplied only to the owner's local
    // environment; CI verifies that no copy is committed to the repository.
    assertGitDoesNotTrack(relativePath);
  }
});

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
          actor_id: owner.id,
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
          actor_id: owner.id,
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

    const alteredPayloadReplay = store.reconcileOfflineMutations(
      [{
        id: 'mut-1-altered', actor_id: owner.id, transaction_id: txId,
        base_revision: startRev, endpoint: '/api/descendants', method: 'POST',
        payload: { name: 'Different payload under reused transaction ID' },
        created_at: new Date().toISOString(), label: 'Altered replay',
      }],
      owner
    );
    assert.equal(alteredPayloadReplay.results[0].status, 'conflict_review', 'reused transaction ID with a different payload must not be treated as an idempotent replay');

    const internals = store as unknown as {
      state: { processed_tx_ids: string[]; offline_tx_receipts: Record<string, { request_fingerprint: string }> };
      persistToDisk: () => boolean;
    };
    internals.state.processed_tx_ids = Array.from({ length: 2000 }, (_, index) => `legacy-window-${index}`);
    assert.ok(internals.state.offline_tx_receipts[txId]?.request_fingerprint);
    assert.equal(internals.persistToDisk(), true, 'evicted hot-window state and durable receipt must persist');

    const reloadedStore = new RecursiveEarthStore({ dataFile, backupRoot });
    const replayAfterRestart = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-1-restart',
          actor_id: owner.id,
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
    assert.equal(replayAfterRestart.results[0].status, 'already_applied_idempotent', 'durable receipt must survive restart and legacy-window eviction');

    const alteredAfterRestart = reloadedStore.reconcileOfflineMutations(
      [{
        id: 'mut-1-altered-restart', actor_id: owner.id, transaction_id: txId,
        base_revision: startRev, endpoint: '/api/descendants', method: 'POST',
        payload: { name: 'Altered after restart' },
        created_at: new Date().toISOString(), label: 'Altered after restart',
      }],
      owner
    );
    assert.equal(alteredAfterRestart.results[0].status, 'conflict_review', 'durable receipt must reject a changed request after restart');

    // Stale base_revision returns conflict_review
    const conflictOut = reloadedStore.reconcileOfflineMutations(
      [
        {
          id: 'mut-stale',
          actor_id: owner.id,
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
          actor_id: owner.id,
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

test('WS-2.3: duplicate transaction IDs in one batch are rejected before any colliding mutation applies', () => {
  const { dir, store, owner } = createIsolatedStore('re-ws2-offline-tx-collision-');
  try {
    const startRevision = store.getCurrentDescendantSyncRevision();
    const beforeCount = store.listDescendantsForUser(owner).length;
    const transactionId = `tx-collision-${crypto.randomUUID()}`;
    const results = store.reconcileOfflineMutations(
      [
        {
          id: 'mut-collision-a', actor_id: owner.id, transaction_id: transactionId,
          base_revision: startRevision, endpoint: '/api/descendants', method: 'POST',
          payload: { name: 'Collision Candidate A', purpose: 'Must not be applied.' },
          created_at: new Date().toISOString(), label: 'Collision A',
        },
        {
          id: 'mut-collision-b', actor_id: owner.id, transaction_id: transactionId,
          base_revision: startRevision, endpoint: '/api/descendants', method: 'POST',
          payload: { name: 'Collision Candidate B', purpose: 'Must not be applied.' },
          created_at: new Date().toISOString(), label: 'Collision B',
        },
      ],
      owner
    );

    assert.equal(results.results.length, 2);
    assert.deepEqual(results.results.map((item) => item.status), ['conflict_review', 'conflict_review']);
    assert.ok(results.results.every((item) => item.message.includes('Duplicate transaction_id')));
    assert.equal(store.listDescendantsForUser(owner).length, beforeCount, 'neither colliding payload may create a descendant');
    assert.equal(store.getCurrentDescendantSyncRevision(), startRevision, 'collision rejection must not advance the sync revision');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WS-2.3: final reconciliation audit failure is surfaced without undoing committed mutations', () => {
  const { dir, dataFile, backupRoot, store, owner } = createIsolatedStore('re-ws2-offline-audit-');
  try {
    const startRevision = store.getCurrentDescendantSyncRevision();
    const transactionId = `tx-audit-warning-${crypto.randomUUID()}`;
    const internals = store as unknown as {
      state: { audit_logs: Array<{ event_type: string }> };
      persistToDisk: () => boolean;
    };
    const originalPersist = internals.persistToDisk.bind(store);
    internals.persistToDisk = (() => {
      if (internals.state.audit_logs[0]?.event_type === 'OFFLINE_SYNC_RECONCILED') return false;
      return originalPersist();
    }) as typeof internals.persistToDisk;

    const output = store.reconcileOfflineMutations(
      [{
        id: 'mut-audit-warning', actor_id: owner.id, transaction_id: transactionId,
        base_revision: startRevision, endpoint: '/api/descendants', method: 'POST',
        payload: { name: 'Committed Despite Summary Audit Failure', purpose: 'Verify audit warning semantics.' },
        created_at: new Date().toISOString(), label: 'Audit warning test',
      }],
      owner
    );

    assert.equal(output.results[0].status, 'applied', 'the independently committed mutation remains applied');
    assert.equal(output.results[0].persistence_failed, undefined, 'the mutation commit itself succeeded');
    assert.equal(output.audit_persisted, false, 'the final batch audit failure is reported separately');

    const reloaded = new RecursiveEarthStore({ dataFile, backupRoot });
    assert.ok(
      reloaded.listDescendantsForUser(owner).some((item) => item.name === 'Committed Despite Summary Audit Failure'),
      'the committed descendant must survive reload despite the final summary audit failure'
    );
    const replay = reloaded.reconcileOfflineMutations(
      [{
        id: 'mut-audit-warning-replay', actor_id: owner.id, transaction_id: transactionId,
        base_revision: startRevision, endpoint: '/api/descendants', method: 'POST',
        payload: { name: 'Committed Despite Summary Audit Failure', purpose: 'Verify audit warning semantics.' },
        created_at: new Date().toISOString(), label: 'Exact replay',
      }],
      owner
    );
    assert.equal(replay.results[0].status, 'already_applied_idempotent', 'the durable receipt prevents unsafe replay');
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
          actor_id: owner.id,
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
          actor_id: owner.id,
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
          actor_id: owner.id,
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
  assert.match(restore, /restoreAuditHistory = JSON\.parse/);
  assert.match(restore, /const persistenceDiagnostics = \(this\.state\.audit_logs \|\| \[\]\)\.filter/);
  assert.doesNotMatch(restore, /syncAuditLogToSupabase\(failAudit\)/);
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
    ) => boolean;
    const internalStore = store as unknown as {
      persistToDisk: PersistHook;
      createPreOperationBackup: (...args: unknown[]) => unknown;
    };
    // Isolate the primary-write/last-good rollback phase from mandatory pre-operation
    // backup creation and its audit commit, which have separate failure-injection coverage.
    internalStore.createPreOperationBackup = () => ({ id: 'at-restore-rollback-pre-backup' });
    const originalPersistToDisk = internalStore.persistToDisk;
    let injectedFailure = false;
    internalStore.persistToDisk = function (targetState, options) {
      const persisted = originalPersistToDisk.call(store, targetState, options);
      if (options?.skipLastGood && !injectedFailure) {
        injectedFailure = true;
        throw new Error('Injected failure after primary write and before .last-good promotion.');
      }
      return persisted;
    };

    const restored = store.confirmEncryptedBackupRestore({
      stageId: preview.preview!.stage_id,
      confirmPhrase: 'CONFIRM RESTORE LIVE STATE',
      expectedBackupId: preview.preview!.backup_id,
      owner,
    });

    assert.equal(injectedFailure, true, 'failure must be injected after the primary candidate is written');
    assert.equal(restored.ok, false, 'restore must report failure when the post-primary commit phase fails');
    assert.equal(restored.persistenceFailed, true, 'restore must distinguish durable-write conflicts from invalid input');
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

test('WS-3: Supabase session revocation identifiers are stable across token refresh and scoped to one session', () => {
  const authUserId = '11111111-1111-4111-8111-111111111111';
  const firstId = createSupabaseSessionId(authUserId, 'verified-session-A');
  const refreshedId = createSupabaseSessionId(authUserId, 'verified-session-A');
  const nextSessionId = createSupabaseSessionId(authUserId, 'verified-session-B');
  const otherUserId = createSupabaseSessionId('22222222-2222-4222-8222-222222222222', 'verified-session-A');

  assert.equal(firstId, refreshedId, 'access-token refreshes within one Supabase session retain the revocation key');
  assert.notEqual(firstId, nextSessionId, 'a different device session receives a separate revocation key');
  assert.notEqual(firstId, otherUserId, 'revocation keys are bound to the verified Auth UUID');
  assert.match(firstId, /^sb_[a-f0-9]{64}$/);
  assert.equal(firstId.includes('verified-session-A'), false, 'revocation identifier must not expose session material');
});
