import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  createGlobalIntent,
  createParticipantJournal,
  createParticipantRecord,
  deriveAppliedParticipantJournal,
} from '../server/globalTransactionProtocol.ts';
import { NativeGlobalTransactionCoordinator } from '../server/receiptArchive/nativeGlobalTransactionCoordinator.ts';
import { NativeParticipantJournalStore } from '../server/receiptArchive/nativeParticipantJournalStore.ts';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';

const addon = loadNativeReceiptDescriptorAddon();
const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const childProgram = `
  import fs from 'node:fs';
  import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
  import { NativeGlobalTransactionCoordinator } from './server/receiptArchive/nativeGlobalTransactionCoordinator.ts';
  import { NativeParticipantJournalStore } from './server/receiptArchive/nativeParticipantJournalStore.ts';
  import { createParticipantJournal, createParticipantReceipt } from './server/globalTransactionProtocol.ts';
  import { createHash } from 'node:crypto';
  const args = JSON.parse(process.argv[1]);
  if (args.startFile) {
    fs.writeFileSync(args.readyFile, 'ready');
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(args.startFile)) Atomics.wait(pause, 0, 0, 5);
  }
  const digest = value => createHash('sha256').update(value).digest('hex');
  const native = loadNativeReceiptDescriptorAddon();
  const coordinatorDirectory = native.openTrusted(args.coordinatorRoot);
  const globalDirectory = native.openTrusted(args.globalRoot);
  const globalStore = new NativeParticipantJournalStore(globalDirectory, coordinatorDirectory);
  const participantDirectories = [];
  const stores = new Map();
  const policies = new Map();
  const crash = (phase, participantId) => {
    if (args.crashAt === phase || args.crashAt === phase + ':' + participantId) process.kill(process.pid, 'SIGKILL');
  };
  for (const item of args.participants) {
    const directory = native.openTrusted(item.root);
    participantDirectories.push(directory);
    stores.set(item.participantId, new NativeParticipantJournalStore(
      directory, coordinatorDirectory, phase => crash(phase),
    ));
    policies.set(item.participantId, item.policy);
  }
  try {
    if (args.mode === 'global') {
      const coordinator = new NativeGlobalTransactionCoordinator(
        globalStore, stores, policies, (phase, participantId) => crash(phase, participantId),
      );
      const { intent_sha256: _intentDigest, ...intentBody } = args.intent;
      coordinator.execute(intentBody);
    } else if (args.mode === 'snapshot') {
      globalStore.runWithConsistentReadSnapshot(() => {
        const readHeads = () => args.participants.map(item =>
          stores.get(item.participantId).readLatestJournal(item.participantId)?.journal_sha256 ?? null,
        );
        const before = readHeads();
        fs.writeFileSync(args.readyFile, JSON.stringify(before));
        const pause = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(args.releaseFile)) Atomics.wait(pause, 0, 0, 5);
        const after = readHeads();
        if (JSON.stringify(after) !== JSON.stringify(before)) {
          throw new Error('mixed_generation_observed_inside_consistent_snapshot');
        }
      });
    } else if (args.mode === 'local') {
      const item = args.participants[0];
      const store = stores.get(item.participantId);
      const transaction = args.localTransaction;
      const payload = Buffer.from(item.localPayload, 'base64');
      const stagedName = store.stageOperationPayload(transaction, 0, payload);
      const prepared = createParticipantJournal({
        format_version: 1, participant_id: item.participantId, epoch_id: args.localEpoch,
        transaction_id: transaction, sequence: 1, previous_journal_sha256: null,
        operations: [{ name: item.targetName, staged_name: stagedName, predecessor_sha256: item.initialSha,
          result_sha256: digest(payload), byte_length: payload.byteLength }],
        phase: 'prepared', created_at: new Date().toISOString(),
      });
      store.stagePreparedJournal(null, prepared);
      const applied = store.applyPreparedJournal(null, prepared);
      store.appendJournal(null, applied);
      store.writeParticipantReceipt(createParticipantReceipt({
        format_version: 1, epoch_id: args.localEpoch, transaction_id: transaction,
        participant_id: item.participantId, journal_sha256: applied.journal_sha256,
        result_set_sha256: digest(JSON.stringify(applied.operations)),
        committed_at: prepared.created_at,
      }));
    }
  } finally {
    for (const directory of participantDirectories) directory.close();
    globalDirectory.close();
    coordinatorDirectory.close();
  }
`;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-global-crash-'));
  const coordinatorRoot = path.join(root, 'coordinator');
  const globalRoot = path.join(root, 'global');
  fs.mkdirSync(coordinatorRoot, { mode: 0o700 });
  fs.mkdirSync(globalRoot, { mode: 0o700 });
  const coordinatorDirectory = addon.openTrusted(coordinatorRoot);
  const globalDirectory = addon.openTrusted(globalRoot);
  const globalStore = new NativeParticipantJournalStore(globalDirectory, coordinatorDirectory);
  const epoch = randomUUID();
  const transaction = randomUUID();
  const participants = [];
  const stores: NativeParticipantJournalStore[] = [];
  try {
    for (let index = 0; index < 3; index += 1) {
      const participantRoot = path.join(root, `participant-${index}`);
      fs.mkdirSync(participantRoot, { mode: 0o700 });
      const directory = addon.openTrusted(participantRoot);
      const identity = directory.getDirectoryIdentity?.();
      if (!identity) throw new Error('native_directory_identity_v5_unavailable');
      const policy = sha(`global-crash-policy-${index}`);
      const store = new NativeParticipantJournalStore(directory, coordinatorDirectory);
      const record = createParticipantRecord({
        trusted_root: participantRoot,
        directory_identity: {
          dev64: identity.dev64.toString(), ino64: identity.ino64.toString(),
          mode: identity.mode, uid: identity.uid, gid: identity.gid,
        },
        policy_sha256: policy,
      });
      store.registerParticipant(record, policy);
      const targetName = `participant-${index}.json`;
      const payload = Buffer.from(`global-result-${index}`);
      const stagedName = store.stageOperationPayload(transaction, 0, payload);
      const prepared = createParticipantJournal({
        format_version: 1, participant_id: record.participant_id, epoch_id: epoch,
        transaction_id: transaction, sequence: 1, previous_journal_sha256: null,
        operations: [{ name: targetName, staged_name: stagedName, predecessor_sha256: null,
          result_sha256: sha(payload), byte_length: payload.byteLength }],
        phase: 'prepared', created_at: new Date().toISOString(),
      });
      store.stagePreparedJournal(null, prepared);
      participants.push({
        root: participantRoot, participantId: record.participant_id, policy, targetName,
        globalPayload: payload.toString('base64'), initialSha: null, preparedJournal: prepared,
        recordSha: record.record_sha256,
      });
      assert.equal(store.readLatestJournal(record.participant_id), null);
      stores.push(store);
      directory.close();
    }
    const entries = participants.map((item, index) => ({
      participant_id: item.participantId,
      participant_record_sha256: item.recordSha,
      expected_journal_sha256: null,
      prepared_journal_sha256: item.preparedJournal.journal_sha256,
      next_journal_sha256: deriveAppliedParticipantJournal(item.preparedJournal).journal_sha256,
    })).sort((a, b) => a.participant_id < b.participant_id ? -1 : 1);
    const exactIntent = createGlobalIntent({
      format_version: 1, epoch_id: epoch, transaction_id: transaction,
      participants: entries, created_at: new Date().toISOString(),
    });
    return {
      root, coordinatorRoot, globalRoot, participants, intent: exactIntent,
      localEpoch: randomUUID(), localTransaction: randomUUID(),
      cleanup() {
        for (const store of stores) { /* descriptors are closed below */ void store; }
        globalDirectory.close();
        coordinatorDirectory.close();
        fs.rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    globalDirectory.close();
    coordinatorDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function runChild(args: Record<string, unknown>) {
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram, JSON.stringify(args)], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 45_000,
    env: { ...process.env },
  });
}


async function runChildrenTogether(leftArgs: Record<string, unknown>, rightArgs: Record<string, unknown>) {
  const startRoot = String(leftArgs.coordinatorRoot);
  const startFile = path.join(startRoot, `.race-start-${randomUUID()}`);
  const children = [leftArgs, rightArgs].map((args, index) => {
    const readyFile = `${startFile}.${index}.ready`;
    const childArgs = { ...args, startFile, readyFile };
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram, JSON.stringify(childArgs)], {
      cwd: process.cwd(), env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('simultaneous writer child timed out')); }, 45_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    });
    return { readyFile, done };
  });
  const deadline = Date.now() + 15_000;
  while (!children.every(child => fs.existsSync(child.readyFile))) {
    if (Date.now() > deadline) throw new Error('simultaneous writer children did not reach barrier');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  fs.writeFileSync(startFile, 'go');
  const [left, right] = await Promise.all(children.map(child => child.done));
  return [left, right] as const;
}

function recover(f: ReturnType<typeof fixture>) {
  const coordinatorDirectory = addon.openTrusted(f.coordinatorRoot);
  const globalDirectory = addon.openTrusted(f.globalRoot);
  const globalStore = new NativeParticipantJournalStore(globalDirectory, coordinatorDirectory);
  const stores = new Map<string, NativeParticipantJournalStore>();
  const policies = new Map<string, string>();
  const directories = f.participants.map(item => addon.openTrusted(item.root));
  try {
    f.participants.forEach((item, index) => {
      stores.set(item.participantId, new NativeParticipantJournalStore(directories[index], coordinatorDirectory));
      policies.set(item.participantId, item.policy);
    });
    return new NativeGlobalTransactionCoordinator(globalStore, stores, policies).recoverAll();
  } finally {
    for (const directory of directories) directory.close();
    globalDirectory.close();
    coordinatorDirectory.close();
  }
}

const crashBoundaries = [
  'after_global_intent_durable',
  'after_intent_durable',
  'after_target_published',
  'after_targets_synced',
  'after_journal_unlinked_before_sync',
  'after_participant_applied_journal_published',
  'after_participant_receipt_published',
  'after_terminal_global_receipt_published',
] as const;

for (const crashAt of crashBoundaries) {
  test(`fresh-process three-participant SIGKILL recovery is repeatable at ${crashAt}`, () => {
    const f = fixture();
    try {
      const child = runChild({
        mode: 'global', crashAt, coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: f.participants, intent: f.intent,
      });
      assert.equal(child.signal, 'SIGKILL', `child must be SIGKILLed at ${crashAt}: ${child.stderr}`);
      const recovered = recover(f);
      assert.equal(recovered.length, 1);
      for (const item of f.participants) {
        assert.equal(fs.readFileSync(path.join(item.root, item.targetName), 'utf8'),
          Buffer.from(item.globalPayload, 'base64').toString('utf8'));
      }
      assert.deepEqual(recover(f).map(receipt => receipt.receipt_sha256),
        recovered.map(receipt => receipt.receipt_sha256), 'a second fresh recovery must be idempotent');
    } finally {
      f.cleanup();
    }
  });
}


for (const phase of ['after_participant_applied_journal_published', 'after_participant_receipt_published'] as const) {
  test(`fresh-process three-participant SIGKILL recovery completes after the final participant at ${phase}`, () => {
    const f = fixture();
    try {
      const finalParticipant = f.participants[f.participants.length - 1];
      const child = runChild({
        mode: 'global', crashAt: `${phase}:${finalParticipant.participantId}`,
        coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: f.participants, intent: f.intent,
      });
      assert.equal(child.signal, 'SIGKILL', `child must terminate at final participant ${phase}: ${child.stderr}`);
      const recovered = recover(f);
      assert.equal(recovered.length, 1);
      for (const item of f.participants) {
        assert.equal(fs.readFileSync(path.join(item.root, item.targetName), 'utf8'),
          Buffer.from(item.globalPayload, 'base64').toString('utf8'));
      }
      assert.deepEqual(recover(f).map(receipt => receipt.receipt_sha256),
        recovered.map(receipt => receipt.receipt_sha256));
    } finally {
      f.cleanup();
    }
  });
}

test('simultaneous global/local writers serialize on the participant directory under process contention', async () => {
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const f = fixture();
    try {
      const localArgs = {
        mode: 'local', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: [{ ...f.participants[0], localPayload: Buffer.from(`local-race-${iteration}`).toString('base64') }],
        localEpoch: f.localEpoch, localTransaction: f.localTransaction,
      };
      const globalArgs = {
        mode: 'global', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: f.participants, intent: f.intent,
      };
      const [local, global] = await runChildrenTogether(localArgs, globalArgs);
      assert.equal(local.signal, null, local.stderr);
      assert.equal(global.signal, null, global.stderr);
      assert.notEqual(local.code === 0, global.code === 0,
        `exactly one competing writer must commit (iteration ${iteration}); local=${local.stderr}; global=${global.stderr}`);
      const globalReceipt = fs.existsSync(path.join(f.coordinatorRoot,
        `re-global-receipt-${f.intent.epoch_id}-${f.intent.transaction_id}.json`));
      const actual = fs.readFileSync(path.join(f.participants[0].root, f.participants[0].targetName), 'utf8');
      if (global.code === 0) {
        assert.equal(globalReceipt, true, 'global winner must publish its terminal receipt');
        assert.equal(actual, Buffer.from(f.participants[0].globalPayload, 'base64').toString('utf8'));
      } else {
        assert.equal(globalReceipt, false, 'losing global writer must not publish a terminal receipt');
        assert.equal(actual, Buffer.from(localArgs.participants[0].localPayload, 'base64').toString('utf8'));
        assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
          `re-global-intent-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), false,
          'stale global intent must be rejected before durable publication');
        assert.deepEqual(recover(f), [], 'no stale intent should remain for restart recovery');
      }
    } finally {
      f.cleanup();
    }
  }
});

test('global and local writers fail closed in either serialization order', () => {
  for (const winner of ['local', 'global'] as const) {
    const f = fixture();
    try {
      const localArgs = {
        mode: 'local', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: [{
          ...f.participants[0], localPayload: Buffer.from('local-result').toString('base64'),
        }],
        localEpoch: f.localEpoch, localTransaction: f.localTransaction,
      };
      const globalArgs = {
        mode: 'global', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: f.participants, intent: f.intent,
      };
      if (winner === 'local') {
        const local = runChild(localArgs);
        assert.equal(local.status, 0, local.stderr);
        const global = runChild(globalArgs);
        assert.notEqual(global.status, 0, 'global writer must reject the stale participant journal predecessor before intent publication');
        assert.equal(fs.readFileSync(path.join(f.participants[0].root, f.participants[0].targetName), 'utf8'), 'local-result');
        assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
          `re-global-intent-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), false);
        assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
          `re-global-receipt-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), false);
      } else {
        const global = runChild(globalArgs);
        assert.equal(global.status, 0, global.stderr);
        const local = runChild(localArgs);
        assert.notEqual(local.status, 0, 'local writer must reject the stale target predecessor');
        assert.equal(fs.readFileSync(path.join(f.participants[0].root, f.participants[0].targetName), 'utf8'),
          Buffer.from(f.participants[0].globalPayload, 'base64').toString('utf8'));
        assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
          `re-global-receipt-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), true);
      }
    } finally {
      f.cleanup();
    }
  }
});


test('consistent multi-participant reader gate prevents a mixed-generation snapshot', async () => {
  const f = fixture();
  const snapshotReady = path.join(f.root, 'snapshot.ready');
  const snapshotRelease = path.join(f.root, 'snapshot.release');
  const writerReady = path.join(f.root, 'writer.ready');
  const writerStart = path.join(f.root, 'writer.start');
  const spawnTracked = (args: Record<string, unknown>) => {
    const child = spawn(process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', childProgram, JSON.stringify(args)],
      { cwd: process.cwd(), env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>(
      resolve => child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr })),
    );
    return { child, done };
  };
  const waitFor = async (file: string) => {
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(file)) {
      if (Date.now() > deadline) throw new Error(`barrier file was not published: ${file}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  let snapshot: ReturnType<typeof spawnTracked> | undefined;
  let writer: ReturnType<typeof spawnTracked> | undefined;
  try {
    snapshot = spawnTracked({
      mode: 'snapshot', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
      participants: f.participants, readyFile: snapshotReady, releaseFile: snapshotRelease,
    });
    await waitFor(snapshotReady);
    writer = spawnTracked({
      mode: 'global', startFile: writerStart, readyFile: writerReady,
      coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
      participants: f.participants, intent: f.intent,
    });
    await waitFor(writerReady);
    fs.writeFileSync(writerStart, 'go');
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.notEqual(writer.child.exitCode, 0,
      'a writer must not commit while a consistent multi-participant read snapshot is held');
    assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
      `re-global-intent-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), false,
      'a contending writer must not publish an intent during the snapshot');
    for (const item of f.participants) {
      assert.equal(fs.existsSync(path.join(item.root, item.targetName)), false,
        'participant targets must remain at the pre-snapshot generation');
    }
    fs.writeFileSync(snapshotRelease, 'release');
    const snapshotResult = await snapshot.done;
    assert.equal(snapshotResult.code, 0, snapshotResult.stderr);
    const firstWriterResult = await writer.done;
    if (firstWriterResult.code !== 0) {
      // Native lock contention is fail-fast on this capability. Retry after
      // the snapshot scope releases; the successor must then make progress.
      const retry = runChild({
        mode: 'global', coordinatorRoot: f.coordinatorRoot, globalRoot: f.globalRoot,
        participants: f.participants, intent: f.intent,
      });
      assert.equal(retry.status, 0, retry.stderr);
    }
    for (const item of f.participants) {
      assert.equal(fs.readFileSync(path.join(item.root, item.targetName), 'utf8'),
        Buffer.from(item.globalPayload, 'base64').toString('utf8'));
    }
  } finally {
    if (snapshot && snapshot.child.exitCode === null) snapshot.child.kill('SIGKILL');
    if (writer && writer.child.exitCode === null) writer.child.kill('SIGKILL');
    f.cleanup();
  }
});


test('global coordinator lock remains poisoned after durable intent roll-forward failure', () => {
  const f = fixture();
  const coordinatorDirectory = addon.openTrusted(f.coordinatorRoot);
  const globalDirectory = addon.openTrusted(f.globalRoot);
  const globalStore = new NativeParticipantJournalStore(globalDirectory, coordinatorDirectory);
  const stores = new Map<string, NativeParticipantJournalStore>();
  const policies = new Map<string, string>();
  const directories = f.participants.map(item => addon.openTrusted(item.root));
  try {
    f.participants.forEach((item, index) => {
      stores.set(item.participantId, new NativeParticipantJournalStore(directories[index], coordinatorDirectory));
      policies.set(item.participantId, item.policy);
    });
    const coordinator = new NativeGlobalTransactionCoordinator(
      globalStore, stores, policies,
      phase => { if (phase === 'after_global_intent_durable') throw new Error('injected_post_intent_failure'); },
    );
    const { intent_sha256: _intentDigest, ...intentBody } = f.intent;
    assert.throws(() => coordinator.execute(intentBody), /injected_post_intent_failure/);
    assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
      `re-global-intent-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), true,
      'the durable intent must remain available for fresh-process recovery');
    assert.throws(() => globalStore.runWithCoordinatorLock(() => undefined),
      /native_shared_writer_coordinator_poisoned/,
      'the same process must not admit another writer after durable uncertainty');
    for (const item of f.participants) {
      const probe = addon.openTrusted(item.root);
      try {
        assert.throws(() => probe.lockExclusive(),
          'each participant flock must remain held after the global intent becomes uncertain');
      } finally {
        probe.close();
      }
    }
  } finally {
    for (const directory of directories) directory.close();
    globalDirectory.close();
    coordinatorDirectory.close();
    f.cleanup();
  }
});


test('global intent publication directory-sync failure retains the published intent and every participant lock', () => {
  const f = fixture();
  const coordinatorRaw = addon.openTrusted(f.coordinatorRoot);
  const coordinatorDirectory = new Proxy(coordinatorRaw, {
    get(target, property) {
      if (property === 'sync') {
        return () => {
          syncCalls += 1;
          if (syncCalls === 2) throw new Error('injected_post_publication_directory_sync_failure');
          return target.sync();
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as typeof coordinatorRaw;
  let syncCalls = 0;
  const globalDirectory = addon.openTrusted(f.globalRoot);
  const globalStore = new NativeParticipantJournalStore(globalDirectory, coordinatorDirectory);
  const stores = new Map<string, NativeParticipantJournalStore>();
  const policies = new Map<string, string>();
  const participantDirectories = f.participants.map(item => addon.openTrusted(item.root));
  try {
    f.participants.forEach((item, index) => {
      stores.set(item.participantId, new NativeParticipantJournalStore(participantDirectories[index], coordinatorDirectory));
      policies.set(item.participantId, item.policy);
    });
    const coordinator = new NativeGlobalTransactionCoordinator(globalStore, stores, policies);
    const { intent_sha256: _digest, ...body } = f.intent;
    assert.throws(() => coordinator.execute(body), /injected_post_publication_directory_sync_failure/);
    assert.equal(fs.existsSync(path.join(f.coordinatorRoot,
      `re-global-intent-${f.intent.epoch_id}-${f.intent.transaction_id}.json`)), true,
      'the intent remains visible after the post-publication directory-sync failure');
    assert.throws(() => globalStore.runWithCoordinatorLock(() => undefined),
      /native_shared_writer_coordinator_poisoned/);
    for (const item of f.participants) {
      const probe = addon.openTrusted(item.root);
      try {
        assert.throws(() => probe.lockExclusive(),
          'every participant flock remains held across uncertain intent publication');
      } finally {
        probe.close();
      }
    }
  } finally {
    for (const directory of participantDirectories) directory.close();
    globalDirectory.close();
    coordinatorRaw.close();
    f.cleanup();
  }
});

test('participant immutable publication completes correctly when native writes are short', () => {
  const f = fixture();
  const participantRaw = addon.openTrusted(f.participants[0].root);
  const coordinatorDirectory = addon.openTrusted(f.coordinatorRoot);
  const participantDirectory = new Proxy(participantRaw, {
    get(target, property) {
      if (property === 'createExclusive') {
        return (name: string, mode?: number) => {
          const file = target.createExclusive(name, mode);
          return new Proxy(file, {
            get(fileTarget, fileProperty) {
              if (fileProperty === 'write') {
                return (bytes: Buffer) => fileTarget.write(bytes.subarray(0, Math.min(7, bytes.byteLength)));
              }
              const value = Reflect.get(fileTarget, fileProperty, fileTarget);
              return typeof value === 'function' ? value.bind(fileTarget) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as typeof participantRaw;
  try {
    const store = new NativeParticipantJournalStore(participantDirectory, coordinatorDirectory);
    const transactionId = randomUUID();
    const payload = Buffer.from('short-write-publication-must-loop-until-complete');
    const stagedName = store.stageOperationPayload(transactionId, 0, payload);
    assert.deepEqual(fs.readFileSync(path.join(f.participants[0].root, stagedName)), payload);
  } finally {
    participantRaw.close();
    coordinatorDirectory.close();
    f.cleanup();
  }
});

test('participant staging stays bound to the opened directory after pathname substitution', () => {
  const f = fixture();
  const participantRoot = f.participants[0].root;
  const displacedRoot = path.join(f.root, 'participant-original-descriptor-root');
  const participantDirectory = addon.openTrusted(participantRoot);
  const coordinatorDirectory = addon.openTrusted(f.coordinatorRoot);
  try {
    fs.renameSync(participantRoot, displacedRoot);
    fs.mkdirSync(participantRoot, { mode: 0o700 });
    const store = new NativeParticipantJournalStore(participantDirectory, coordinatorDirectory);
    const payload = Buffer.from('descriptor-bound-after-path-substitution');
    const stagedName = store.stageOperationPayload(randomUUID(), 0, payload);
    assert.deepEqual(fs.readFileSync(path.join(displacedRoot, stagedName)), payload);
    assert.equal(fs.existsSync(path.join(participantRoot, stagedName)), false,
      'publication must not follow the substituted pathname to the replacement directory');
    assert.deepEqual(fs.readdirSync(participantRoot), []);
  } finally {
    participantDirectory.close();
    coordinatorDirectory.close();
    f.cleanup();
  }
});

test('reversed participant-map order cannot deadlock competing global writers', async () => {
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const f = fixture();
    try {
      const forward = {
        mode: 'global',
        coordinatorRoot: f.coordinatorRoot,
        globalRoot: f.globalRoot,
        participants: f.participants,
        intent: f.intent,
      };
      const reversed = {
        ...forward,
        participants: [...f.participants].reverse(),
      };
      const [left, right] = await runChildrenTogether(forward, reversed);
      assert.equal(left.signal, null, left.stderr);
      assert.equal(right.signal, null, right.stderr);
      assert.notEqual(left.code === 0, right.code === 0,
        `exactly one reversed-order contender must commit (iteration ${iteration}); left=${left.stderr}; right=${right.stderr}`);
      assert.equal(recover(f).length, 1, 'the winning global transaction must be recoverably receipted');
      for (const item of f.participants) {
        assert.equal(fs.readFileSync(path.join(item.root, item.targetName), 'utf8'),
          Buffer.from(item.globalPayload, 'base64').toString('utf8'));
      }
    } finally {
      f.cleanup();
    }
  }
});
