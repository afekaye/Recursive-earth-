import {
  acknowledgeReceiptOutboxEntry,
  assertReceiptOutboxMatchesAuthoritativeReceipts,
  listPendingReceiptOutbox,
  toReceiptArchiveRecord,
  type OfflineReceiptIdentity,
  type ReceiptArchiveReceipt,
  type ReceiptOutboxAcknowledgement,
  type ReceiptOutboxState,
} from "./receiptOutbox.ts";

/**
 * Deliberately isolated adapter contract.
 *
 * This module does not open the native addon, start a service, or connect itself
 * to RecursiveEarthStore. The caller must supply a process-shared drain lease
 * with a monotonically increasing fencing token and a durable compare-and-swap
 * acknowledgement commit. A process-local mutex is not sufficient.
 */
export interface ReceiptArchiveDrainSnapshot {
  receipt_outbox: ReceiptOutboxState;
  offline_tx_receipts: Record<string, OfflineReceiptIdentity>;
}

export interface ReceiptArchiveAcknowledgementCommit {
  tx_id: string;
  expected_outbox_entry: ReceiptOutboxState[string];
  expected_authoritative_receipt: OfflineReceiptIdentity;
  next_outbox: ReceiptOutboxState;
  acknowledgement: ReceiptOutboxAcknowledgement;
  fencing_token: string;
}

export type ReceiptArchiveCommitResult = "committed" | "already_committed";

export interface ReceiptArchiveDrainDependencies {
  /** Must be cross-process and issue a monotonically increasing fencing token. */
  withDrainLease<T>(
    work: (fencingToken: string) => Promise<T>
  ): Promise<T>;
  loadSnapshot(): Promise<ReceiptArchiveDrainSnapshot>;
  archive: {
    append(receipt: ReceiptArchiveReceipt): Promise<"committed" | "replayed">;
    /** Must return only after archive manifest/segment integrity verification. */
    lookup(txId: string): Promise<ReceiptArchiveReceipt | undefined>;
  };
  /**
   * One durable CAS commit: verify fencing token and exact current identities,
   * persist the acknowledgement evidence, and replace receipt_outbox with
   * next_outbox. Never mutate offline_tx_receipts.
   */
  commitAcknowledgement(
    commit: ReceiptArchiveAcknowledgementCommit
  ): Promise<ReceiptArchiveCommitResult>;
}

export interface ReceiptArchiveDrainResult {
  examined: number;
  appended: number;
  replayed: number;
  acknowledged: number;
  last_acknowledged_tx_id?: string;
}

function fail(code: string): never {
  throw new Error(code);
}

function sameEntry(
  left: ReceiptOutboxState[string],
  right: ReceiptOutboxState[string]
): boolean {
  return left.tx_id === right.tx_id &&
    left.actor_id === right.actor_id &&
    left.request_fingerprint === right.request_fingerprint &&
    left.base_revision === right.base_revision &&
    left.endpoint === right.endpoint &&
    left.method === right.method &&
    left.committed_at === right.committed_at &&
    left.outcome === right.outcome;
}

function validateFencingToken(token: unknown): asserts token is string {
  if (typeof token !== "string" || token.length === 0 || token.length > 256 ||
      token.trim() !== token || /[\\u0000-\\u001f\\u007f]/.test(token)) {
    fail("receipt_archive_drain_fencing_token_invalid");
  }
}

export async function drainReceiptArchiveOutbox(
  dependencies: ReceiptArchiveDrainDependencies,
  limit = 32
): Promise<ReceiptArchiveDrainResult> {
  if (!dependencies || typeof dependencies.withDrainLease !== "function" ||
      typeof dependencies.loadSnapshot !== "function" ||
      typeof dependencies.commitAcknowledgement !== "function" ||
      !dependencies.archive ||
      typeof dependencies.archive.append !== "function" ||
      typeof dependencies.archive.lookup !== "function") {
    fail("receipt_archive_drain_dependencies_incomplete");
  }
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 512) {
    fail("receipt_archive_drain_limit_invalid");
  }

  return dependencies.withDrainLease(async (fencingToken) => {
    validateFencingToken(fencingToken);
    const snapshot = await dependencies.loadSnapshot();
    if (!snapshot || !snapshot.receipt_outbox || !snapshot.offline_tx_receipts) {
      fail("receipt_archive_drain_snapshot_invalid");
    }

    // Every pending item must still have an exact authoritative ledger record.
    assertReceiptOutboxMatchesAuthoritativeReceipts(
      snapshot.receipt_outbox,
      snapshot.offline_tx_receipts
    );

    const pending = listPendingReceiptOutbox(snapshot.receipt_outbox, limit);
    const result: ReceiptArchiveDrainResult = {
      examined: pending.length,
      appended: 0,
      replayed: 0,
      acknowledged: 0,
    };

    for (const entry of pending) {
      const authoritative = snapshot.offline_tx_receipts[entry.tx_id];
      if (!authoritative || !sameEntry(
        { ...entry, tx_id: entry.tx_id },
        {
          tx_id: entry.tx_id,
          ...authoritative,
          outcome: "applied",
        }
      )) {
        fail("receipt_archive_drain_authoritative_identity_mismatch");
      }

      const archiveRecord = toReceiptArchiveRecord(entry);
      const appendResult = await dependencies.archive.append(archiveRecord);
      if (appendResult === "committed") result.appended += 1;
      else if (appendResult === "replayed") result.replayed += 1;
      else fail("receipt_archive_append_result_invalid");

      // lookup() is the readback gate; append success alone is never an ack.
      const readback = await dependencies.archive.lookup(entry.tx_id);
      if (!readback) fail("receipt_archive_verified_readback_missing");

      const acknowledgementResult = acknowledgeReceiptOutboxEntry(
        snapshot.receipt_outbox,
        entry.tx_id,
        readback
      );

      const commitResult = await dependencies.commitAcknowledgement({
        tx_id: entry.tx_id,
        expected_outbox_entry: entry,
        expected_authoritative_receipt: authoritative,
        next_outbox: acknowledgementResult.outbox,
        acknowledgement: acknowledgementResult.acknowledgement,
        fencing_token: fencingToken,
      });
      if (commitResult !== "committed" && commitResult !== "already_committed") {
        fail("receipt_archive_acknowledgement_commit_result_invalid");
      }

      snapshot.receipt_outbox = acknowledgementResult.outbox;
      result.acknowledged += 1;
      result.last_acknowledged_tx_id = entry.tx_id;
    }

    return result;
  });
}
