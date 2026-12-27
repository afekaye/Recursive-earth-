import { randomUUID } from 'node:crypto';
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
): Buffer | null {
  try {
    const file = directory.openRead(name);
    try {
      const bytes = file.read(MAX_RECORD_BYTES);
      file.assertUnchanged();
      return bytes;
    } finally {
      file.close();
    }
  } catch (error) {
    if (error instanceof Error && /ENOENT|not found|does not exist/i.test(error.message)) return null;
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
      const written = file.write(bytes);
      if (written !== bytes.byteLength) throw new Error('native_participant_short_write');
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
    this.participantDirectory.lockExclusive();
    try {
      this.participantDirectory.assertLocked();
      return run();
    } finally {
      this.participantDirectory.unlock();
    }
  }

  private withCoordinatorLock<T>(run: () => T): T {
    this.coordinatorDirectory.lockExclusive();
    try {
      this.coordinatorDirectory.assertLocked();
      return run();
    } finally {
      this.coordinatorDirectory.unlock();
    }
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

  appendJournal(
    previous: ParticipantJournal | null,
    next: ParticipantJournal,
  ): ParticipantJournal {
    return this.withParticipantLock(() => {
      const checked = validateParticipantJournal(next);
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

  readLatestJournal(participantId: string): ParticipantJournal | null {
    return this.withParticipantLock(() => this.readLatestJournalUnlocked(participantId));
  }

  writeParticipantReceipt(receipt: ParticipantReceipt): ParticipantReceipt {
    return this.withParticipantLock(() => {
      const checked = validateParticipantReceipt(receipt);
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
