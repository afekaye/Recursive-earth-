import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  createParticipantJournal,
  createParticipantRecord,
  createGlobalIntent,
  createParticipantReceipt,
  deriveAppliedParticipantJournal,
} from '../server/globalTransactionProtocol.ts';
import { NativeParticipantJournalStore } from '../server/receiptArchive/nativeParticipantJournalStore.ts';
import { NativeGlobalTransactionCoordinator } from '../server/receiptArchive/nativeGlobalTransactionCoordinator.ts';
import { reopenGlobalParticipants } from '../server/receiptArchive/nativeParticipantResolver.ts';

function sha(value: string): string { return createHash('sha256').update(value).digest('hex'); }

function memoryDirectory(options: { failUnlock?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  let locked = false;
  const capability = {
    assertPrivate() {},
    getMountIdentity() { return { identityAbiVersion: 4, mntIdUnique: 99n, mntIdUniqueValid: true as const }; },
    getDirectoryIdentity() {
      return { identityAbiVersion: 5, dev64: 55n, ino64: 77n, mode: 0o40700, uid: 1000, gid: 1000, identityValid: true as const };
    },
    lockExclusive() { if (locked) throw new Error('already locked'); locked = true; },
    assertLocked() { if (!locked) throw new Error('not locked'); },
    unlock() { if (!locked) throw new Error('not locked'); if (options.failUnlock) throw new Error('injected_unlock_failure'); locked = false; },
    list() { return [...files.keys()].sort(); },
    assertEntryIdentity() {},
    sync() {},
    close() {},
    createExclusive(name: string) {
      if (files.has(name)) throw new Error('EEXIST');
      let bytes = Buffer.alloc(0);
      let closed = false;
      return {
        write(chunk: Buffer) { if (closed) throw new Error('closed'); bytes = Buffer.concat([bytes, chunk]); return chunk.length; },
        sync() {},
        close() { if (closed) throw new Error('closed'); closed = true; files.set(name, Buffer.from(bytes)); },
      };
    },
    openRead(name: string) {
      const bytes = files.get(name);
      if (!bytes) {
        const error = new Error('ENOENT') as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      }
      let closed = false;
      let offset = 0;
      return {
        read(maxBytes: number) { if (closed) throw new Error('closed'); const chunk = Buffer.from(bytes.subarray(offset, offset + maxBytes)); offset += chunk.length; return chunk; },
        assertUnchanged() {},
        close() { closed = true; },
      };
    },
    publish(stage: string, destination: string, noReplace: boolean) {
      const bytes = files.get(stage);
      if (!bytes) throw new Error('ENOENT stage');
      if (noReplace && files.has(destination)) throw new Error('EEXIST destination');
      files.set(destination, bytes);
      files.delete(stage);
    },
  };
  return { capability: capability as never, files };
}


test('participant unlock failure poisons and retains the enclosing global writer fence', () => {
  const participantDir = memoryDirectory({ failUnlock: true });
  const coordinatorDir = memoryDirectory();
  const store = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);

  assert.throws(() => store.runWithParticipantLock(() => 'operation complete'), /injected_unlock_failure/);
  assert.throws(() => store.runWithCoordinatorLock(() => 'successor'), /native_shared_writer_coordinator_poisoned/);
  assert.throws(() => store.runWithParticipantLock(() => 'successor'), /native_shared_writer_coordinator_poisoned/);
});

test('coordinator unlock failure poisons the shared fence and rejects successor work', () => {
  const participantDir = memoryDirectory();
  const coordinatorDir = memoryDirectory({ failUnlock: true });
  const store = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);

  assert.throws(() => store.runWithCoordinatorLock(() => 'operation complete'), /injected_unlock_failure/);
  assert.throws(() => store.runWithCoordinatorLock(() => 'successor'), /native_shared_writer_coordinator_poisoned/);
  assert.throws(() => store.runWithParticipantLock(() => 'successor'), /native_shared_writer_coordinator_poisoned/);
});

test('participant identity and append-only journal survive a fresh store instance', () => {
  const participantDir = memoryDirectory();
  const coordinatorDir = memoryDirectory();
  const policy = sha('trusted policy');
  const store = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);
  const record = createParticipantRecord({
    trusted_root: '/srv/recursive-earth/participant-a',
    directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
    policy_sha256: policy,
  });
  assert.equal(store.registerParticipant(record, policy).record_sha256, record.record_sha256);

  const epoch = randomUUID();
  const transaction = randomUUID();
  const first = createParticipantJournal({
    format_version: 1, participant_id: record.participant_id, epoch_id: epoch, transaction_id: transaction,
    sequence: 1, previous_journal_sha256: null,
    operations: [{ name: 'state.json', staged_name: `re-op-${transaction}-0-${sha('after')}.bin`, predecessor_sha256: sha('before'), result_sha256: sha('after'), byte_length: 5 }],
    phase: 'applied', created_at: new Date().toISOString(),
  });
  assert.equal(store.appendJournal(null, first).journal_sha256, first.journal_sha256);

  // New object over the same persistent directory models a new process reopening
  // the descriptor after restart; it must not silently adopt another inode/policy.
  const restarted = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);
  assert.equal(restarted.readParticipant(policy)?.record_sha256, record.record_sha256);
  assert.equal(restarted.readLatestJournal(record.participant_id)?.journal_sha256, first.journal_sha256);
  assert.throws(() => restarted.readParticipant(sha('different policy')), /participant_identity_or_policy_changed/);
});



test('restart resolver opens only allowlisted roots and captures fresh mount identity', () => {
  const epoch = randomUUID(), transaction = randomUUID();
  const coordinatorDir = memoryDirectory();
  const roots = [memoryDirectory(), memoryDirectory()];
  const policies = [sha('policy-a'), sha('policy-b')];
  const records = roots.map((root, index) => {
    const store = new NativeParticipantJournalStore(root.capability, coordinatorDir.capability);
    const record = createParticipantRecord({
      trusted_root: `/srv/recursive-earth/participant-${index}`,
      directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
      policy_sha256: policies[index],
    });
    store.registerParticipant(record, policies[index]);
    const payload = Buffer.from(`participant-${index}-result`);
    const payloadSha = createHash('sha256').update(payload).digest('hex');
    const stagedName = store.stageOperationPayload(transaction, 0, payload);
    const prepared = createParticipantJournal({
      format_version: 1, participant_id: record.participant_id, epoch_id: epoch, transaction_id: transaction,
      sequence: 1, previous_journal_sha256: null,
      operations: [{ name: `state-${index}.json`, staged_name: stagedName, predecessor_sha256: null,
        result_sha256: payloadSha, byte_length: payload.byteLength }],
      phase: 'prepared', created_at: new Date().toISOString(),
    });
    store.stagePreparedJournal(null, prepared);
    return { record, prepared, policy: policies[index], root };
  });
  const participants = records.map(item => ({
    participant_id: item.record.participant_id,
    participant_record_sha256: item.record.record_sha256,
    expected_journal_sha256: null,
    prepared_journal_sha256: item.prepared.journal_sha256,
    next_journal_sha256: deriveAppliedParticipantJournal(item.prepared).journal_sha256,
  })).sort((a, b) => a.participant_id < b.participant_id ? -1 : 1);
  const intent = createGlobalIntent({ format_version: 1, epoch_id: epoch, transaction_id: transaction,
    participants, created_at: new Date().toISOString() });
  const byRoot = new Map(records.map(item => [item.record.trusted_root, item.root.capability]));
  const addon = { openTrusted: (root: string) => byRoot.get(root) } as never;
  const allowlist = new Map(records.map(item => [item.record.participant_id, {
    participant_id: item.record.participant_id, trusted_root: item.record.trusted_root, policy_sha256: item.policy,
  }]));
  const reopened = reopenGlobalParticipants(intent, allowlist, addon, coordinatorDir.capability);
  assert.equal(reopened.participants.size, 2);
  for (const item of records) {
    assert.equal(reopened.mountIdentityByParticipant.get(item.record.participant_id)?.mntIdUnique, 99n);
    assert.equal(reopened.policyDigestByParticipant.get(item.record.participant_id), item.policy);
  }
  reopened.close();
  assert.throws(() => reopenGlobalParticipants(intent, new Map(), addon, coordinatorDir.capability),
    /global_transaction_participant_not_allowlisted/);
});

test('prepared participant manifest is durable only when every staged payload hash and length match', () => {
  const participantDir = memoryDirectory();
  const coordinatorDir = memoryDirectory();
  const policy = sha('policy');
  const store = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);
  const record = createParticipantRecord({
    trusted_root: '/srv/recursive-earth/participant-c',
    directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
    policy_sha256: policy,
  });
  store.registerParticipant(record, policy);
  const epoch = randomUUID(), transaction = randomUUID();
  const payload = Buffer.from('durable next generation');
  const payloadSha = createHash('sha256').update(payload).digest('hex');
  const stagedName = store.stageOperationPayload(transaction, 0, payload);
  const prepared = createParticipantJournal({
    format_version: 1, participant_id: record.participant_id, epoch_id: epoch, transaction_id: transaction,
    sequence: 1, previous_journal_sha256: null,
    operations: [{ name: 'state.json', staged_name: stagedName, predecessor_sha256: null,
      result_sha256: payloadSha, byte_length: payload.byteLength }],
    phase: 'prepared', created_at: new Date().toISOString(),
  });
  assert.equal(store.stagePreparedJournal(null, prepared).journal_sha256, prepared.journal_sha256);
  const restarted = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);
  assert.equal(restarted.readPreparedJournal(record.participant_id, epoch, transaction, prepared.journal_sha256)?.journal_sha256,
    prepared.journal_sha256);
  participantDir.files.set(stagedName, Buffer.from('tampered'));
  assert.throws(() => restarted.stagePreparedJournal(null, prepared), /native_participant_staged_payload_missing_or_corrupt/);
});

test('participant journal storage rejects stale predecessor CAS and preserves the committed chain', () => {
  const participantDir = memoryDirectory();
  const coordinatorDir = memoryDirectory();
  const policy = sha('policy');
  const store = new NativeParticipantJournalStore(participantDir.capability, coordinatorDir.capability);
  const record = createParticipantRecord({
    trusted_root: '/srv/recursive-earth/participant-b',
    directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
    policy_sha256: policy,
  });
  store.registerParticipant(record, policy);
  const epoch = randomUUID(), transaction = randomUUID();
  const first = createParticipantJournal({
    format_version: 1, participant_id: record.participant_id, epoch_id: epoch, transaction_id: transaction,
    sequence: 1, previous_journal_sha256: null,
    operations: [{ name: 'ledger.json', staged_name: `re-op-${transaction}-0-${sha('v1')}.bin`, predecessor_sha256: null, result_sha256: sha('v1'), byte_length: 2 }],
    phase: 'applied', created_at: new Date().toISOString(),
  });
  store.appendJournal(null, first);
  const second = createParticipantJournal({
    format_version: 1, participant_id: record.participant_id, epoch_id: epoch, transaction_id: transaction,
    sequence: 2, previous_journal_sha256: first.journal_sha256,
    operations: [{ name: 'ledger.json', staged_name: `re-op-${transaction}-0-${sha('v2')}.bin`, predecessor_sha256: sha('v1'), result_sha256: sha('v2'), byte_length: 2 }],
    phase: 'applied', created_at: new Date().toISOString(),
  });
  store.appendJournal(first, second);
  // Replaying the exact committed append is idempotent; a stale predecessor
  // attempting to republish the old root journal must still fail CAS.
  assert.equal(store.appendJournal(first, second).journal_sha256, second.journal_sha256);
  assert.throws(() => store.appendJournal(null, first), /native_participant_journal_predecessor_cas_conflict/);
  assert.equal(store.readLatestJournal(record.participant_id)?.journal_sha256, second.journal_sha256);
});

test('recovery accepts a completed historical global intent after participant journals advance', () => {
  const coordinatorDir = memoryDirectory();
  const globalParticipantDir = memoryDirectory();
  const policies = [sha('historical-policy-a'), sha('historical-policy-b')];
  const participantRoots = [memoryDirectory(), memoryDirectory()];
  const participants = participantRoots.map((root, index) => {
    const store = new NativeParticipantJournalStore(root.capability, coordinatorDir.capability);
    const record = createParticipantRecord({
      trusted_root: `/srv/recursive-earth/historical-participant-${index}`,
      directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
      policy_sha256: policies[index],
    });
    store.registerParticipant(record, policies[index]);
    return { root, store, record, policy: policies[index] };
  });

  const epoch = randomUUID();
  const transaction = randomUUID();
  const preparedByParticipant = participants.map((participant, index) => createParticipantJournal({
    format_version: 1, participant_id: participant.record.participant_id, epoch_id: epoch, transaction_id: transaction,
    sequence: 1, previous_journal_sha256: null,
    operations: [{ name: `state-${index}.json`, staged_name: `re-op-${transaction}-0-${sha(`first-state-${index}`)}.bin`,
      predecessor_sha256: null, result_sha256: sha(`first-state-${index}`), byte_length: 13 }],
    phase: 'prepared', created_at: new Date().toISOString(),
  }));
  const appliedByParticipant = preparedByParticipant.map(deriveAppliedParticipantJournal);
  const receipts = participants.map((participant, index) => {
    participant.store.appendJournal(null, appliedByParticipant[index]);
    return participant.store.writeParticipantReceipt(createParticipantReceipt({
      format_version: 1, epoch_id: epoch, transaction_id: transaction,
      participant_id: participant.record.participant_id,
      journal_sha256: appliedByParticipant[index].journal_sha256,
      result_set_sha256: sha(JSON.stringify(appliedByParticipant[index].operations)),
      committed_at: preparedByParticipant[index].created_at,
    }));
  });

  const intentBody = {
    format_version: 1 as const, epoch_id: epoch, transaction_id: transaction,
    participants: participants.map((participant, index) => ({
      participant_id: participant.record.participant_id,
      participant_record_sha256: participant.record.record_sha256,
      expected_journal_sha256: null,
      prepared_journal_sha256: preparedByParticipant[index].journal_sha256,
      next_journal_sha256: appliedByParticipant[index].journal_sha256,
    })).sort((a, b) => a.participant_id < b.participant_id ? -1 : 1),
    created_at: preparedByParticipant[0].created_at,
  };
  const intent = createGlobalIntent(intentBody);
  const globalStore = new NativeParticipantJournalStore(globalParticipantDir.capability, coordinatorDir.capability);
  assert.equal(globalStore.writeGlobalIntent(intentBody).intent_sha256, intent.intent_sha256);
  const terminal = globalStore.writeGlobalReceipt({
    format_version: 1, epoch_id: epoch, transaction_id: transaction,
    intent_sha256: intent.intent_sha256,
    participant_receipts: receipts.map(receipt => ({
      participant_id: receipt.participant_id, receipt_sha256: receipt.receipt_sha256,
    })).sort((a, b) => a.participant_id < b.participant_id ? -1 : 1),
    committed_at: preparedByParticipant[0].created_at,
  });

  // Later local transactions advance both participant chains. Replaying the
  // earlier global intent must validate its terminal receipt set, not compare
  // the old result generations against the newer journal heads.
  participants.forEach((participant, index) => {
    const applied = appliedByParticipant[index];
    const laterEpoch = randomUUID();
    const laterTransaction = randomUUID();
    const later = createParticipantJournal({
      format_version: 1, participant_id: participant.record.participant_id, epoch_id: laterEpoch,
      transaction_id: laterTransaction, sequence: 2, previous_journal_sha256: applied.journal_sha256,
      operations: [{ name: `state-${index}.json`, staged_name: `re-op-${laterTransaction}-0-${sha(`later-state-${index}`)}.bin`,
        predecessor_sha256: sha(`first-state-${index}`), result_sha256: sha(`later-state-${index}`), byte_length: 12 }],
      phase: 'applied', created_at: new Date().toISOString(),
    });
    participant.store.appendJournal(applied, later);
  });

  const recovery = new NativeGlobalTransactionCoordinator(
    globalStore,
    new Map(participants.map(item => [item.record.participant_id, item.store])),
    new Map(participants.map(item => [item.record.participant_id, item.policy])),
  );
  assert.deepEqual(recovery.recoverAll().map(receipt => receipt.receipt_sha256), [terminal.receipt_sha256]);
});

test('execute does not publish a successor while an earlier global intent is unresolved', () => {
  const coordinatorDir = memoryDirectory();
  const globalParticipantDir = memoryDirectory();
  const participants = [0, 1].map(index => {
    const policy = sha(`pending-policy-${index}`);
    const store = new NativeParticipantJournalStore(memoryDirectory().capability, coordinatorDir.capability);
    const record = createParticipantRecord({
      trusted_root: `/srv/recursive-earth/pending-participant-${index}`,
      directory_identity: { dev64: '55', ino64: '77', mode: 0o40700, uid: 1000, gid: 1000 },
      policy_sha256: policy,
    });
    store.registerParticipant(record, policy);
    return { store, record, policy };
  });
  const globalStore = new NativeParticipantJournalStore(globalParticipantDir.capability, coordinatorDir.capability);

  const makeIntent = (epoch: string, transaction: string, label: string) => {
    const prepared = participants.map((participant, index) => createParticipantJournal({
      format_version: 1, participant_id: participant.record.participant_id, epoch_id: epoch,
      transaction_id: transaction, sequence: 1, previous_journal_sha256: null,
      operations: [{ name: `state-${index}.json`, staged_name: `re-op-${transaction}-0-${sha(`${label}-${index}`)}.bin`,
        predecessor_sha256: null, result_sha256: sha(`${label}-${index}`), byte_length: 8 }],
      phase: 'prepared', created_at: new Date().toISOString(),
    }));
    return {
      format_version: 1 as const, epoch_id: epoch, transaction_id: transaction,
      participants: participants.map((participant, index) => ({
        participant_id: participant.record.participant_id,
        participant_record_sha256: participant.record.record_sha256,
        expected_journal_sha256: null,
        prepared_journal_sha256: prepared[index].journal_sha256,
        next_journal_sha256: deriveAppliedParticipantJournal(prepared[index]).journal_sha256,
      })).sort((a, b) => a.participant_id < b.participant_id ? -1 : 1),
      created_at: prepared[0].created_at,
    };
  };

  const firstIntent = makeIntent(randomUUID(), randomUUID(), 'first');
  globalStore.writeGlobalIntent(firstIntent);
  const secondIntent = makeIntent(randomUUID(), randomUUID(), 'second');
  const coordinator = new NativeGlobalTransactionCoordinator(
    globalStore,
    new Map(participants.map(item => [item.record.participant_id, item.store])),
    new Map(participants.map(item => [item.record.participant_id, item.policy])),
  );

  assert.throws(() => coordinator.execute(secondIntent), /global_transaction_prepared_journal_missing/);
  const durableIntentNames = [...coordinatorDir.files.keys()]
    .filter(name => /^re-global-intent-[0-9a-f-]{36}-[0-9a-f-]{36}\.json$/.test(name));
  assert.equal(durableIntentNames.length, 1,
    'the unresolved earlier intent remains durable and the successor intent is not published');
  assert.throws(() => globalStore.runWithCoordinatorLock(() => undefined),
    /native_shared_writer_coordinator_poisoned/,
    'the unresolved durable intent must poison the coordinator until fresh-process recovery');
});
