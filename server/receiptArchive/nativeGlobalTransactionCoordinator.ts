import { createHash } from 'node:crypto';
import {
  assertGlobalReceiptCompletesIntent,
  assertParticipantJournalExtends,
  createParticipantReceipt,
  validateGlobalIntent,
  validateGlobalReceipt,
  validateParticipantRecord,
  type GlobalIntent,
  type GlobalIntentBody,
  type GlobalReceipt,
  type ParticipantReceipt,
  type ParticipantJournal,
} from '../globalTransactionProtocol.ts';
import { NativeParticipantJournalStore } from './nativeParticipantJournalStore.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
function resultSetSha256(journal: { operations: readonly unknown[] }): string {
  return sha256(JSON.stringify(journal.operations));
}

/**
 * Roll-forward-only coordinator. Global intent is durably published before
 * the first participant journal is changed. Every participant is locked in
 * UUID order while recovery/commit runs; locks are released in reverse order.
 */
export interface NativeParticipantRollForwardExecutor {
  /**
   * Must apply every operation through the participant's native transaction
   * coordinator using exact predecessor CAS, verify target readback, and return
   * only after the exact desired result is durable. It must be idempotent after
   * a crash between target publication and journal publication.
   */
  apply(input: {
    intent: GlobalIntent;
    participantId: string;
    previous: ParticipantJournal | null;
    desired: ParticipantJournal;
  }): void;
}

export class NativeGlobalTransactionCoordinator {
  private readonly participants: Map<string, NativeParticipantJournalStore>;

  constructor(
    private readonly globalStore: NativeParticipantJournalStore,
    participants: ReadonlyMap<string, NativeParticipantJournalStore>,
    private readonly policyDigestByParticipant: ReadonlyMap<string, string>,
    private readonly executor: NativeParticipantRollForwardExecutor,
  ) {
    this.participants = new Map(participants);
  }

  private withOrderedLocks<T>(ids: readonly string[], run: () => T): T {
    const ordered = [...ids].sort();
    const acquire = (index: number): T => {
      if (index >= ordered.length) return run();
      const store = this.participants.get(ordered[index]);
      if (!store) throw new Error('global_transaction_participant_unavailable');
      return store.runWithParticipantLock(() => acquire(index + 1));
    };
    return acquire(0);
  }

  execute(body: GlobalIntentBody): GlobalReceipt {
    const intent = this.globalStore.runWithCoordinatorLock(() => {
      const sealed = this.globalStore.writeGlobalIntent(body);
      return validateGlobalIntent(sealed);
    });
    return this.rollForward(intent);
  }

  recoverAll(): GlobalReceipt[] {
    return this.globalStore.runWithCoordinatorLock(() => {
      const intents = this.globalStore.readGlobalIntents();
      const receipts: GlobalReceipt[] = [];
      for (const intent of intents) receipts.push(this.rollForward(intent));
      return receipts;
    });
  }

  private rollForward(rawIntent: GlobalIntent): GlobalReceipt {
    const intent = validateGlobalIntent(rawIntent);
    return this.globalStore.runWithCoordinatorLock(() =>
      this.withOrderedLocks(intent.participants.map(item => item.participant_id), () => {
        const participantReceipts: ParticipantReceipt[] = [];
        for (const expected of intent.participants) {
          const store = this.participants.get(expected.participant_id);
          if (!store) throw new Error('global_transaction_participant_unavailable');
          const policyDigest = this.policyDigestByParticipant.get(expected.participant_id);
          if (!policyDigest) throw new Error('global_transaction_participant_policy_unavailable');
          const record = store.readParticipant(policyDigest);
          if (!record || record.participant_id !== expected.participant_id ||
              record.record_sha256 !== expected.participant_record_sha256) {
            throw new Error('global_transaction_participant_identity_mismatch');
          }

          const current = store.readLatestJournal(expected.participant_id);
          const alreadyAtResult = current?.journal_sha256 === expected.next_journal_sha256;
          if (!alreadyAtResult) {
            if ((current?.journal_sha256 ?? null) !== expected.expected_journal_sha256) {
              throw new Error('global_transaction_predecessor_cas_conflict');
            }
            const next = store.readJournalByDigest(expected.participant_id, expected.next_journal_sha256);
            if (!next) throw new Error('global_transaction_prepared_journal_missing');
            if (next.phase !== 'applied') throw new Error('global_transaction_desired_journal_not_applied');
            assertParticipantJournalExtends(current, next);
            // No target is mutated by this coordinator itself. A separately
            // implemented native executor must prove exact durable target state.
            this.executor.apply({ intent, participantId: expected.participant_id, previous: current, desired: next });
            store.appendJournal(current, next);
          }

          const committed = store.readLatestJournal(expected.participant_id);
          if (!committed || committed.journal_sha256 !== expected.next_journal_sha256 ||
              committed.epoch_id !== intent.epoch_id || committed.transaction_id !== intent.transaction_id) {
            throw new Error('global_transaction_roll_forward_readback_mismatch');
          }
          const existing = store.readParticipantReceipt(intent.epoch_id, intent.transaction_id);
          if (existing) {
            if (existing.journal_sha256 !== committed.journal_sha256 ||
                existing.participant_id !== expected.participant_id ||
                existing.epoch_id !== intent.epoch_id ||
                existing.transaction_id !== intent.transaction_id) {
              throw new Error('global_transaction_participant_receipt_conflict');
            }
            participantReceipts.push(existing);
          } else {
            const receipt = createParticipantReceipt({
              format_version: 1,
              epoch_id: intent.epoch_id,
              transaction_id: intent.transaction_id,
              participant_id: expected.participant_id,
              journal_sha256: committed.journal_sha256,
              result_set_sha256: resultSetSha256(committed),
              committed_at: intent.created_at,
            });
            participantReceipts.push(store.writeParticipantReceipt(receipt));
          }
        }

        const receiptBody = {
          format_version: 1 as const,
          epoch_id: intent.epoch_id,
          transaction_id: intent.transaction_id,
          intent_sha256: intent.intent_sha256,
          participant_receipts: participantReceipts
            .map(receipt => ({ participant_id: receipt.participant_id, receipt_sha256: receipt.receipt_sha256 }))
            .sort((a, b) => a.participant_id < b.participant_id ? -1 : 1),
          committed_at: intent.created_at,
        };
        const existingGlobal = this.globalStore.readGlobalReceipt(intent.epoch_id, intent.transaction_id);
        const globalReceipt = existingGlobal
          ? validateGlobalReceipt(existingGlobal)
          : this.globalStore.writeGlobalReceipt(receiptBody);
        assertGlobalReceiptCompletesIntent(intent, participantReceipts, globalReceipt);
        return globalReceipt;
      }),
    );
  }
}
