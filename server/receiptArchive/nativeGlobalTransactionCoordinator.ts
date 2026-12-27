import { createHash } from 'node:crypto';
import {
  assertGlobalReceiptCompletesIntent,
  createParticipantReceipt,
  createGlobalIntent,
  deriveAppliedParticipantJournal,
  validateGlobalIntent,
  validateGlobalReceipt,
  type GlobalIntent,
  type GlobalIntentBody,
  type GlobalReceipt,
  type ParticipantReceipt,
} from '../globalTransactionProtocol.ts';
import { NativeParticipantJournalStore } from './nativeParticipantJournalStore.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
function resultSetSha256(journal: { operations: readonly unknown[] }): string {
  return sha256(JSON.stringify(journal.operations));
}

export type NativeGlobalTransactionPhase =
  | 'after_global_intent_durable'
  | 'after_participant_applied_journal_published'
  | 'after_participant_receipt_published'
  | 'after_terminal_global_receipt_published';

/**
 * Roll-forward-only coordinator. The shared global writer fence is acquired
 * before any participant lock. Participant operations are visited in the
 * protocol's validated stable UUID order; local participant writers and readers
 * re-enter the same global fence before touching their participant directory.
 * The global fence remains held across intent publication and roll-forward.
 */
export class NativeGlobalTransactionCoordinator {
  private readonly participants: Map<string, NativeParticipantJournalStore>;

  constructor(
    private readonly globalStore: NativeParticipantJournalStore,
    participants: ReadonlyMap<string, NativeParticipantJournalStore>,
    private readonly policyDigestByParticipant: ReadonlyMap<string, string>,
    private readonly onPhase?: (phase: NativeGlobalTransactionPhase, participantId?: string) => void,
  ) {
    this.participants = new Map(participants);
  }

  execute(body: GlobalIntentBody): GlobalReceipt {
    return this.globalStore.runWithCoordinatorLock(() => {
      // Resolve earlier durable intents before admitting a successor.
      this.recoverAll();
      const proposed = createGlobalIntent(body);
      // Acquire every participant lock after the global fence and retain all
      // locks in stable participant-ID order through intent, journals, receipts
      // and the terminal global receipt. No participant is released mid-commit.
      return this.withParticipantLocks(proposed.participants.map(item => item.participant_id), () => {
        this.assertPredecessors(proposed);
        try {
          // Publication itself can fail after the immutable intent becomes
          // visible (for example, a directory-sync uncertainty). Treat every
          // post-attempt outcome as uncertain and retain the complete lock set.
          const sealed = this.globalStore.writeGlobalIntent(body);
          this.onPhase?.('after_global_intent_durable');
          return this.rollForward(validateGlobalIntent(sealed));
        } catch (error) {
          // Once intent publication succeeds, any incomplete roll-forward is a
          // durable uncertainty. Retain the global lock and all participant locks
          // until capability/process teardown; recovery must run in a fresh process.
          for (const participantId of proposed.participants.map(item => item.participant_id)) {
            this.participants.get(participantId)?.poisonParticipantLock();
          }
          this.globalStore.poisonCoordinatorLock();
          throw error;
        }
      });
    });
  }

  private withParticipantLocks<T>(participantIds: readonly string[], run: () => T): T {
    const ordered = [...participantIds].sort();
    if (ordered.length < 2 || new Set(ordered).size !== ordered.length) {
      throw new Error('global_transaction_participant_lock_set_invalid');
    }
    const stores = ordered.map(id => {
      const store = this.participants.get(id);
      if (!store) throw new Error('global_transaction_participant_unavailable');
      return store;
    });
    const acquire = (index: number): T => {
      if (index === stores.length) return run();
      return stores[index].runWithParticipantLock(() => acquire(index + 1));
    };
    return acquire(0);
  }

  recoverAll(): GlobalReceipt[] {
    return this.globalStore.runWithCoordinatorLock(() => {
      const intents = this.globalStore.readGlobalIntents();
      const receipts: GlobalReceipt[] = [];
      try {
        for (const intent of intents) receipts.push(this.rollForward(intent));
        return receipts;
      } catch (error) {
        if (intents.length > 0) this.globalStore.poisonCoordinatorLock();
        throw error;
      }
    });
  }

  private assertPredecessors(body: GlobalIntentBody): void {
    for (const expected of body.participants) {
      const store = this.participants.get(expected.participant_id);
      if (!store) throw new Error('global_transaction_participant_unavailable');
      const policyDigest = this.policyDigestByParticipant.get(expected.participant_id);
      if (!policyDigest) throw new Error('global_transaction_participant_policy_unavailable');
      const record = store.readParticipant(policyDigest);
      if (!record || record.participant_id !== expected.participant_id ||
          record.record_sha256 !== expected.participant_record_sha256 ||
          record.policy_sha256 !== policyDigest) {
        throw new Error('global_transaction_pre_intent_participant_identity_or_policy_conflict');
      }
      const current = store.readLatestJournal(expected.participant_id);
      if ((current?.journal_sha256 ?? null) !== expected.expected_journal_sha256) {
        throw new Error('global_transaction_pre_intent_predecessor_conflict');
      }
      const prepared = store.readPreparedJournal(
        expected.participant_id, body.epoch_id, body.transaction_id, expected.prepared_journal_sha256,
      );
      if (!prepared || prepared.previous_journal_sha256 !== (current?.journal_sha256 ?? null) ||
          prepared.sequence !== (current?.sequence ?? 0) + 1 ||
          deriveAppliedParticipantJournal(prepared).journal_sha256 !== expected.next_journal_sha256) {
        throw new Error('global_transaction_pre_intent_prepared_journal_conflict');
      }
    }
  }

  private rollForward(rawIntent: GlobalIntent): GlobalReceipt {
    const intent = validateGlobalIntent(rawIntent);
    return this.globalStore.runWithCoordinatorLock(() =>
      this.withParticipantLocks(intent.participants.map(item => item.participant_id), () => {
      try {
      // A terminal receipt makes this intent historical and complete. Participant
      // journals may legitimately have advanced since then, so validate the
      // terminal receipt chain before inspecting the current journal head.
      const terminalReceipt = this.globalStore.readGlobalReceipt(intent.epoch_id, intent.transaction_id);
      if (terminalReceipt) {
        const checkedTerminal = validateGlobalReceipt(terminalReceipt);
        if (checkedTerminal.intent_sha256 !== intent.intent_sha256) {
          throw new Error('global_transaction_terminal_receipt_intent_mismatch');
        }
        const completedParticipantReceipts: ParticipantReceipt[] = [];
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
          const receipt = store.readParticipantReceipt(intent.epoch_id, intent.transaction_id);
          if (!receipt) throw new Error('global_transaction_terminal_participant_receipt_missing');
          completedParticipantReceipts.push(receipt);
        }
        assertGlobalReceiptCompletesIntent(intent, completedParticipantReceipts, checkedTerminal);
        return checkedTerminal;
      }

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

        let committed = store.readLatestJournal(expected.participant_id);
        if (committed?.journal_sha256 !== expected.next_journal_sha256) {
          if ((committed?.journal_sha256 ?? null) !== expected.expected_journal_sha256) {
            throw new Error('global_transaction_predecessor_cas_conflict');
          }
          const prepared = store.readPreparedJournal(
            expected.participant_id, intent.epoch_id, intent.transaction_id, expected.prepared_journal_sha256,
          );
          if (!prepared) throw new Error('global_transaction_prepared_journal_missing');
          if (prepared.sequence !== (committed?.sequence ?? 0) + 1 ||
              prepared.previous_journal_sha256 !== (committed?.journal_sha256 ?? null) ||
              deriveAppliedParticipantJournal(prepared).journal_sha256 !== expected.next_journal_sha256) {
            throw new Error('global_transaction_prepared_journal_predecessor_or_result_mismatch');
          }
          const applied = store.applyPreparedJournal(committed, prepared);
          if (applied.journal_sha256 !== expected.next_journal_sha256) {
            throw new Error('global_transaction_applied_journal_digest_mismatch');
          }
          committed = store.appendJournal(committed, applied);
          this.onPhase?.('after_participant_applied_journal_published', expected.participant_id);
        }

        committed = store.readLatestJournal(expected.participant_id);
        if (!committed || committed.journal_sha256 !== expected.next_journal_sha256 ||
            committed.epoch_id !== intent.epoch_id || committed.transaction_id !== intent.transaction_id ||
            committed.phase !== 'applied') {
          throw new Error('global_transaction_roll_forward_readback_mismatch');
        }
        const existing = store.readParticipantReceipt(intent.epoch_id, intent.transaction_id);
        if (existing) {
          if (existing.journal_sha256 !== committed.journal_sha256 ||
              existing.result_set_sha256 !== resultSetSha256(committed) ||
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
        this.onPhase?.('after_participant_receipt_published', expected.participant_id);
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
      if (!existingGlobal) this.onPhase?.('after_terminal_global_receipt_published');
      assertGlobalReceiptCompletesIntent(intent, participantReceipts, globalReceipt);
      return globalReceipt;
      } catch (error) {
        for (const participantId of intent.participants.map(item => item.participant_id)) {
          this.participants.get(participantId)?.poisonParticipantLock();
        }
        this.globalStore.poisonCoordinatorLock();
        throw error;
      }
    }));
  }
}
