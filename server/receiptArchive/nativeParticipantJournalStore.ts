import { createHash, randomUUID } from 'node:crypto';
import { NativeStoreTransactionCoordinator, type NativeStoreTransactionEntry } from '../nativeStoreTransactionCoordinator.ts';
import {
  assertDurableParticipantIdentityMatches,
  assertParticipantJournalExtends,
  createGlobalIntent,
  createGlobalReceipt,
  createParticipantJournal,
  createParticipantReceipt,
  validateGlobalIntent,
  validateGlobalReceipt,
  validateParticipantJournal,
  validateParticipantReceipt,
  validateParticipantRecord,
  type GlobalIntent,
  type GlobalIntentBody,
  type GlobalReceipt,
  type GlobalReceiptBody,
  type ParticipantJournal,
  type ParticipantRecord,
  type ParticipantReceipt,
} from '../globalTransactionProtocol.ts';
import {
  requireNativeDirectoryIdentityV5,
  type NativeReceiptDirectoryCapability,
} from './nativeCapability.ts';
interface SharedCoordinatorLockState { depth: number; poisoned: boolean; }
interface SharedParticipantLockState { depth: number; poisoned: boolean; }
const coordinatorLockStates = new WeakMap<object, SharedCoordinatorLockState>();
const participantLockStates = new WeakMap<object, SharedParticipantLockState>();

function coordinatorState(directory: object): SharedCoordinatorLockState {
  let state = coordinatorLockStates.get(directory);
  if (!state) { state = { depth: 0, poisoned: false }; coordinatorLockStates.set(directory, state); }
  return state;
}
function participantState(directory: object): SharedParticipantLockState {
  let state = participantLockStates.get(directory);
  if (!state) { state = { depth: 0, poisoned: false }; participantLockStates.set(directory, state); }
  return state;
}


const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const NAME = /^[A-Za-z0-9._-]{1,180}$/;

function encode(value: object): Buffer {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  if (bytes.byteLength < 2 || bytes.byteLength > MAX_RECORD_BYTES) {
    throw new Error('native_participant_record_size_invalid');
  }
  return bytes;
}
function decode<T>(bytes: Buffer, validate: (value: unknown) => T): T {
  if (bytes.byteLength < 2 || bytes.byteLength > MAX_RECORD_BYTES) {
    throw new Error('native_participant_record_size_invalid');
  }
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  return validate(parsed);
}
function readOptional(
  directory: NativeReceiptDirectoryCapability,
  name: string,
  maxBytes = MAX_RECORD_BYTES,
): Buffer | null {
  try {
    const file = directory.openRead(name);
    try {
      directory.assertEntryIdentity(name, file);
      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= maxBytes) {
        const chunk = file.read(Math.min(1024 * 1024, maxBytes + 1 - total));
        if (chunk.byteLength === 0) break;
        total += chunk.byteLength;
        if (total > maxBytes) throw new Error('native_participant_record_size_invalid');
        chunks.push(chunk);
      }
      file.assertUnchanged();
      directory.assertEntryIdentity(name, file);
      return Buffer.concat(chunks, total);
    } finally {
      file.close();
    }
  } catch (error) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT' || (error instanceof Error && /ENOENT|not found|does not exist/i.test(error.message))) return null;
    throw error;
  }
}

/**
 * Immutable, descriptor-relative participant journal storage.
 *
 * The caller supplies already-opened trusted directory capabilities. No path
 * is reopened here. All published records are immutable and use no-replace
 * publication; conflicting bytes are never overwritten or cleaned up.
 */
export class NativeParticipantJournalStore {
  constructor(
    private readonly participantDirectory: NativeReceiptDirectoryCapability,
    private readonly coordinatorDirectory: NativeReceiptDirectoryCapability,
    private readonly onLocalTransactionPhase?: (phase: import('../nativeStoreTransactionCoordinator.ts').NativeStoreTransactionPhase, index?: number) => void,
  ) {
    participantDirectory.assertPrivate();
    coordinatorDirectory.assertPrivate();
    requireNativeDirectoryIdentityV5(participantDirectory);
    requireNativeDirectoryIdentityV5(coordinatorDirectory);
  }

  private publishImmutable(
    directory: NativeReceiptDirectoryCapability,
    destination: string,
    bytes: Buffer,
  ): Buffer {
    if (!NAME.test(destination)) throw new Error('native_participant_name_invalid');
    const stage = `.re-stage-${randomUUID()}`;
    const file = directory.createExclusive(stage, 0o600);
    let closed = false;
    try {
      let offset = 0;
      while (offset < bytes.byteLength) {
        const written = file.write(bytes.subarray(offset));
        if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.byteLength - offset) {
          throw new Error('native_participant_short_write');
        }
        offset += written;
      }
      file.sync();
      file.close();
      closed = true;
      directory.sync();
      try {
        directory.publish(stage, destination, true);
      } catch (publishError) {
        // A prior identical immutable publication is a successful replay.
        const existing = readOptional(directory, destination);
        if (!existing || !existing.equals(bytes)) throw publishError;
      }
      directory.sync();
      const readback = readOptional(directory, destination);
      if (!readback || !readback.equals(bytes)) {
        throw new Error('native_participant_publication_readback_mismatch');
      }
      return readback;
    } finally {
      if (!closed) file.close();
      // Never unlink a stage on an uncertain publication or sync outcome.
    }
  }

  private withParticipantLock<T>(run: () => T): T {
    // Every participant operation, including reads, enters the shared global
    // coordinator scope first. The WeakMap is keyed by the retained native
    // directory capability so distinct store wrappers over that capability
    // share one re-entrant lock owner.
    return this.withCoordinatorLock(() => {
      const state = participantState(this.participantDirectory);
      if (state.depth > 0) {
        state.depth += 1;
        try { return run(); } finally { state.depth -= 1; }
      }
      this.participantDirectory.lockExclusive();
      try {
        this.participantDirectory.assertLocked();
        state.depth = 1;
        return run();
      } finally {
        state.depth = 0;
        // An incomplete durable global transaction poisons every participant
        // lock in its set. Keep the native flock held until process/capability
        // teardown so no same-process writer can cross an unresolved journal.
        if (!state.poisoned) this.participantDirectory.unlock();
      }
    });
  }
  runWithParticipantLock<T>(run: () => T): T { return this.withParticipantLock(run); }

  poisonParticipantLock(): void {
    const state = participantState(this.participantDirectory);
    if (state.depth < 1) throw new Error('native_participant_lock_poison_requires_owned_lock');
    state.poisoned = true;
  }

  private withCoordinatorLock<T>(run: () => T): T {
    const state = coordinatorState(this.coordinatorDirectory);
    if (state.poisoned) throw new Error('native_shared_writer_coordinator_poisoned');
    if (state.depth > 0) {
      state.depth += 1;
      try { return run(); } finally { state.depth -= 1; }
    }
    this.coordinatorDirectory.lockExclusive();
    try {
      this.coordinatorDirectory.assertLocked();
      state.depth = 1;
      return run();
    } finally {
      state.depth = 0;
      // A durable global intent whose roll-forward failed is an unresolved
      // transaction fence. Keep the native lock pinned until capability/process
      // teardown; a fresh process must perform recovery.
      if (!state.poisoned) this.coordinatorDirectory.unlock();
    }
  }
  runWithCoordinatorLock<T>(run: () => T): T { return this.withCoordinatorLock(run); }
  /** Hold the shared global coordinator fence across a complete multi-participant read. */
  runWithConsistentReadSnapshot<T>(read: () => T): T { return this.withCoordinatorLock(read); }

  poisonCoordinatorLock(): void {
    const state = coordinatorState(this.coordinatorDirectory);
    if (state.depth < 1) throw new Error('native_shared_writer_poison_requires_owned_lock');
    state.poisoned = true;
  }

  registerParticipant(record: ParticipantRecord, actualPolicySha256: string): ParticipantRecord {
    return this.withParticipantLock(() => {
      const checked = validateParticipantRecord(record);
      const identity = requireNativeDirectoryIdentityV5(this.participantDirectory);
      assertDurableParticipantIdentityMatches(checked, {
        dev64: identity.dev64.toString(),
        ino64: identity.ino64.toString(),
        mode: identity.mode,
        uid: identity.uid,
        gid: identity.gid,
      }, actualPolicySha256);
      const bytes = encode(checked);
      const readback = this.publishImmutable(this.participantDirectory, 're-participant-v1.json', bytes);
      return decode(readback, validateParticipantRecord);
    });
  }

  readParticipant(actualPolicySha256: string): ParticipantRecord | null {
    return this.withParticipantLock(() => {
      const bytes = readOptional(this.participantDirectory, 're-participant-v1.json');
      if (!bytes) return null;
      const record = decode(bytes, validateParticipantRecord);
      const identity = requireNativeDirectoryIdentityV5(this.participantDirectory);
      assertDurableParticipantIdentityMatches(record, {
        dev64: identity.dev64.toString(), ino64: identity.ino64.toString(),
        mode: identity.mode, uid: identity.uid, gid: identity.gid,
      }, actualPolicySha256);
      return record;
    });
  }

  stageOperationPayload(transactionId: string, index: number, bytes: Buffer): string {
    if (!/^[0-9a-f-]{36}$/.test(transactionId) || !Number.isInteger(index) || index < 0 || index >= 8 ||
        !Buffer.isBuffer(bytes) || bytes.byteLength > 128 * 1024 * 1024) {
      throw new Error('native_participant_operation_payload_invalid');
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    const name = `re-op-${transactionId}-${index}-${sha}.bin`;
    this.withParticipantLock(() => this.publishImmutable(this.participantDirectory, name, bytes));
    return name;
  }

  stagePreparedJournal(previous: ParticipantJournal | null, prepared: ParticipantJournal): ParticipantJournal {
    const checked = validateParticipantJournal(prepared);
    if (checked.phase !== 'prepared') throw new Error('native_participant_prepared_phase_required');
    assertParticipantJournalExtends(previous, checked);
    for (const operation of checked.operations) {
      const staged = readOptional(this.participantDirectory, operation.staged_name, 128 * 1024 * 1024);
      if (!staged || staged.byteLength !== operation.byte_length ||
          createHash('sha256').update(staged).digest('hex') !== operation.result_sha256) {
        throw new Error('native_participant_staged_payload_missing_or_corrupt');
      }
    }
    const name = `re-prepared-${checked.epoch_id}-${checked.transaction_id}-${checked.journal_sha256}.json`;
    return this.withParticipantLock(() => {
      const recordBytes = readOptional(this.participantDirectory, 're-participant-v1.json');
      if (!recordBytes) throw new Error('native_participant_not_registered');
      const record = decode(recordBytes, validateParticipantRecord);
      if (record.participant_id !== checked.participant_id) throw new Error('native_participant_journal_owner_mismatch');
      const current = this.readLatestJournalUnlocked(checked.participant_id);
      if ((current?.journal_sha256 ?? null) !== (previous?.journal_sha256 ?? null)) {
        throw new Error('native_participant_prepared_journal_predecessor_conflict');
      }
      const readback = this.publishImmutable(this.participantDirectory, name, encode(checked));
      return decode(readback, validateParticipantJournal);
    });
  }

  readPreparedJournal(participantId: string, epochId: string, transactionId: string, digest: string): ParticipantJournal | null {
    if (!/^[0-9a-f-]{36}$/.test(epochId) || !/^[0-9a-f-]{36}$/.test(transactionId) || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('native_participant_prepared_journal_locator_invalid');
    }
    return this.withParticipantLock(() => {
      const name = `re-prepared-${epochId}-${transactionId}-${digest}.json`;
      const bytes = readOptional(this.participantDirectory, name);
      if (!bytes) return null;
      const journal = decode(bytes, validateParticipantJournal);
      if (journal.participant_id !== participantId || journal.epoch_id !== epochId ||
          journal.transaction_id !== transactionId || journal.phase !== 'prepared') {
        throw new Error('native_participant_prepared_journal_identity_mismatch');
      }
      return journal;
    });
  }

  applyPreparedJournal(previous: ParticipantJournal | null, prepared: ParticipantJournal): ParticipantJournal {
    // Local commits must acquire the participant lock too. The wrapper takes
    // the shared global fence first, then the participant flock; during global
    // roll-forward both scopes are already owned and are safely re-entered.
    return this.withParticipantLock(() => this.withCoordinatorLock(() => {
      const checked = validateParticipantJournal(prepared);
      if (checked.phase !== 'prepared') throw new Error('native_participant_prepared_phase_required');
      assertParticipantJournalExtends(previous, checked);
      const participantLock = participantState(this.participantDirectory);
      if (participantLock.depth < 1) {
        throw new Error('native_participant_transaction_requires_owned_lock');
      }
      // Global roll-forward already owns the participant flock in canonical
      // participant-ID order. Reuse that verified ownership rather than
      // attempting a second flock acquisition on the same directory inode.
      const coordinator = new NativeStoreTransactionCoordinator(
        this.participantDirectory,
        this.onLocalTransactionPhase,
        undefined,
        true,
      );
      try {
        // Recovery and publication execute under the global-first shared scope.
        coordinator.recover();
        const entries: NativeStoreTransactionEntry[] = [];
        for (const operation of checked.operations) {
          const current = readOptional(this.participantDirectory, operation.name, 128 * 1024 * 1024);
          if (current && current.byteLength === operation.byte_length &&
              createHash('sha256').update(current).digest('hex') === operation.result_sha256) continue;
          if (current === null ? operation.predecessor_sha256 !== null :
              createHash('sha256').update(current).digest('hex') !== operation.predecessor_sha256) {
            throw new Error('native_participant_operation_predecessor_cas_conflict');
          }
          const staged = readOptional(this.participantDirectory, operation.staged_name, 128 * 1024 * 1024);
          if (!staged || staged.byteLength !== operation.byte_length ||
              createHash('sha256').update(staged).digest('hex') !== operation.result_sha256) {
            throw new Error('native_participant_staged_payload_missing_or_corrupt');
          }
          entries.push({ name: operation.name, bytes: staged, expectedCurrentSha256: operation.predecessor_sha256 });
        }
        if (entries.length > 0) coordinator.commit(entries);
        for (const operation of checked.operations) {
          const current = readOptional(this.participantDirectory, operation.name, 128 * 1024 * 1024);
          if (!current || current.byteLength !== operation.byte_length ||
              createHash('sha256').update(current).digest('hex') !== operation.result_sha256) {
            throw new Error('native_participant_operation_result_readback_mismatch');
          }
        }
        const { journal_sha256: _preparedDigest, ...body } = checked;
        return createParticipantJournal({ ...body, phase: 'applied' });
      } catch (error) {
        if (coordinator.hasRetainedLock()) this.poisonCoordinatorLock();
        throw error;
      }
    }));
  }

  appendJournal(
    previous: ParticipantJournal | null,
    next: ParticipantJournal,
  ): ParticipantJournal {
    return this.withParticipantLock(() => {
      const checked = validateParticipantJournal(next);
      if (checked.phase !== 'applied' && checked.phase !== 'receipted') throw new Error('native_participant_applied_phase_required');
      assertParticipantJournalExtends(previous, checked);
      const recordBytes = readOptional(this.participantDirectory, 're-participant-v1.json');
      if (!recordBytes) throw new Error('native_participant_not_registered');
      const record = decode(recordBytes, validateParticipantRecord);
      if (record.participant_id !== checked.participant_id) {
        throw new Error('native_participant_journal_owner_mismatch');
      }
      const current = this.readLatestJournalUnlocked(checked.participant_id);
      if ((current?.journal_sha256 ?? null) !== (previous?.journal_sha256 ?? null)) {
        if (current?.journal_sha256 === checked.journal_sha256) return current;
        throw new Error('native_participant_journal_predecessor_cas_conflict');
      }
      const name = `re-journal-${checked.sequence.toString().padStart(12, '0')}-${checked.journal_sha256}.json`;
      const readback = this.publishImmutable(this.participantDirectory, name, encode(checked));
      return decode(readback, validateParticipantJournal);
    });
  }

  private readLatestJournalUnlocked(participantId: string): ParticipantJournal | null {
    const recordBytes = readOptional(this.participantDirectory, 're-participant-v1.json');
    if (!recordBytes) return null;
    const record = decode(recordBytes, validateParticipantRecord);
    if (record.participant_id !== participantId) throw new Error('native_participant_identity_mismatch');
    const names = this.participantDirectory.list().filter(name => /^re-journal-[0-9]{12}-[a-f0-9]{64}\.json$/.test(name)).sort();
    let previous: ParticipantJournal | null = null;
    for (const name of names) {
      const bytes = readOptional(this.participantDirectory, name);
      if (!bytes) throw new Error('native_participant_journal_disappeared');
      const journal = decode(bytes, validateParticipantJournal);
      if (journal.participant_id !== participantId) throw new Error('native_participant_journal_owner_mismatch');
      assertParticipantJournalExtends(previous, journal);
      previous = journal;
    }
    return previous;
  }

  readJournalByDigest(participantId: string, journalSha256: string): ParticipantJournal | null {
    return this.withParticipantLock(() => {
      if (!/^[a-f0-9]{64}$/.test(journalSha256)) throw new Error('native_participant_journal_digest_invalid');
      const names = this.participantDirectory.list().filter(name =>
        name.endsWith(`-${journalSha256}.json`) &&
        /^re-journal-[0-9]{12}-[a-f0-9]{64}\.json$/.test(name));
      if (names.length === 0) return null;
      if (names.length !== 1) throw new Error('native_participant_journal_digest_ambiguous');
      const bytes = readOptional(this.participantDirectory, names[0]);
      if (!bytes) throw new Error('native_participant_journal_disappeared');
      const journal = decode(bytes, validateParticipantJournal);
      if (journal.participant_id !== participantId || journal.journal_sha256 !== journalSha256) {
        throw new Error('native_participant_journal_identity_mismatch');
      }
      return journal;
    });
  }

  readLatestJournal(participantId: string): ParticipantJournal | null {
    return this.withParticipantLock(() => this.readLatestJournalUnlocked(participantId));
  }

  readParticipantReceipt(epochId: string, transactionId: string): ParticipantReceipt | null {
    return this.withParticipantLock(() => {
      const name = `re-receipt-${epochId}-${transactionId}.json`;
      const bytes = readOptional(this.participantDirectory, name);
      return bytes ? decode(bytes, validateParticipantReceipt) : null;
    });
  }

  writeParticipantReceipt(receipt: ParticipantReceipt): ParticipantReceipt {
    return this.withParticipantLock(() => {
      const checked = validateParticipantReceipt(receipt);
      const recordBytes = readOptional(this.participantDirectory, 're-participant-v1.json');
      if (!recordBytes) throw new Error('native_participant_not_registered');
      const record = decode(recordBytes, validateParticipantRecord);
      const latest = this.readLatestJournalUnlocked(checked.participant_id);
      const expectedResultSetSha256 = createHash('sha256').update(JSON.stringify(latest?.operations ?? [])).digest('hex');
      if (record.participant_id !== checked.participant_id || !latest ||
          latest.journal_sha256 !== checked.journal_sha256 ||
          latest.epoch_id !== checked.epoch_id || latest.transaction_id !== checked.transaction_id ||
          latest.phase !== 'applied' || checked.result_set_sha256 !== expectedResultSetSha256) {
        throw new Error('native_participant_receipt_journal_mismatch');
      }
      const name = `re-receipt-${checked.epoch_id}-${checked.transaction_id}.json`;
      const readback = this.publishImmutable(this.participantDirectory, name, encode(checked));
      return decode(readback, validateParticipantReceipt);
    });
  }

  writeGlobalIntent(body: GlobalIntentBody): GlobalIntent {
    return this.withCoordinatorLock(() => {
      const intent = createGlobalIntent(body);
      const name = `re-global-intent-${intent.epoch_id}-${intent.transaction_id}.json`;
      const readback = this.publishImmutable(this.coordinatorDirectory, name, encode(intent));
      return decode(readback, validateGlobalIntent);
    });
  }

  readGlobalIntents(): GlobalIntent[] {
    return this.withCoordinatorLock(() => {
      const names = this.coordinatorDirectory.list()
        .filter(name => /^re-global-intent-[0-9a-f-]{36}-[0-9a-f-]{36}\.json$/.test(name))
        .sort();
      return names.map(name => {
        const bytes = readOptional(this.coordinatorDirectory, name);
        if (!bytes) throw new Error('native_global_intent_disappeared');
        return decode(bytes, validateGlobalIntent);
      });
    });
  }

  writeGlobalReceipt(body: GlobalReceiptBody): GlobalReceipt {
    return this.withCoordinatorLock(() => {
      const receipt = createGlobalReceipt(body);
      const name = `re-global-receipt-${receipt.epoch_id}-${receipt.transaction_id}.json`;
      const readback = this.publishImmutable(this.coordinatorDirectory, name, encode(receipt));
      return decode(readback, validateGlobalReceipt);
    });
  }

  readGlobalReceipt(epochId: string, transactionId: string): GlobalReceipt | null {
    return this.withCoordinatorLock(() => {
      const name = `re-global-receipt-${epochId}-${transactionId}.json`;
      const bytes = readOptional(this.coordinatorDirectory, name);
      return bytes ? decode(bytes, validateGlobalReceipt) : null;
    });
  }
}

/** Construct an epoch-bound journal body without allowing callers to reuse a previous transaction ID. */
export function newParticipantJournalBody(input: Omit<Parameters<typeof createParticipantJournal>[0], 'format_version' | 'sequence' | 'previous_journal_sha256'> & {
  previous: ParticipantJournal | null;
}): Parameters<typeof createParticipantJournal>[0] {
  const { previous, ...body } = input;
  return {
    ...body,
    format_version: 1,
    sequence: (previous?.sequence ?? 0) + 1,
    previous_journal_sha256: previous?.journal_sha256 ?? null,
  };
}
