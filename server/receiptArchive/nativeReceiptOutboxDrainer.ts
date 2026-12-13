import {
  acknowledgeReceiptOutboxEntry,
  assertReceiptOutboxMatchesAuthoritativeReceipts,
  listPendingReceiptOutbox,
  toReceiptArchiveRecord,
  type OfflineReceiptIdentity,
  type ReceiptArchiveReceipt,
  type ReceiptOutboxAcknowledgement,
  type ReceiptOutboxEntry,
  type ReceiptOutboxState
} from "./receiptOutbox.ts";

export interface ReceiptOutboxDrainSnapshot {
  receipt_outbox?: ReceiptOutboxState;
  offline_tx_receipts: Readonly<Record<string, OfflineReceiptIdentity>>;
}

export interface NativeReceiptArchivePort {
  append(receipt: ReceiptArchiveReceipt): Promise<"committed" | "replayed">;
  lookup(txId: string): Promise<ReceiptArchiveReceipt | undefined>;
}

export interface ReceiptOutboxAcknowledgementCommit {
  tx_id: string;
  expected_entry: ReceiptOutboxEntry;
  next_outbox: ReceiptOutboxState;
  acknowledgement: ReceiptOutboxAcknowledgement;
}

export type ReceiptOutboxAcknowledgementCommitResult =
  | "committed"
  | "already_committed"
  | "conflict";

export interface ReceiptOutboxDrainPersistence {
  /** Read a consistent snapshot of both the pending outbox and authoritative receipt ledger. */
  readSnapshot(): Promise<ReceiptOutboxDrainSnapshot>;
  /**
   * Atomically compare expected_entry with the current pending entry, remove only that
   * entry, and persist the acknowledgement evidence in the same durable state commit.
   * Return already_committed only when the entry is absent AND durable acknowledgement
   * evidence for this transaction exactly matches the supplied acknowledgement.
   * Never implement this as separate writes.
   */
  commitAcknowledgement(
    commit: ReceiptOutboxAcknowledgementCommit
  ): Promise<ReceiptOutboxAcknowledgementCommitResult>;
}

export interface ReceiptOutboxDrainOptions {
  limit?: number;
}

export interface ReceiptOutboxDrainItem {
  tx_id: string;
  archive_result: "committed" | "replayed";
  acknowledgement_result: "committed" | "already_committed";
  archive_receipt_sha256: string;
}

export interface ReceiptOutboxDrainResult {
  considered: number;
  acknowledged: number;
  items: ReceiptOutboxDrainItem[];
}

/** Exact comparison is deliberately stricter than archive append's collision identity. */
function samePendingEntry(left: ReceiptOutboxEntry, right: ReceiptOutboxEntry): boolean {
  return left.tx_id === right.tx_id &&
    left.actor_id === right.actor_id &&
    left.request_fingerprint === right.request_fingerprint &&
    left.base_revision === right.base_revision &&
    left.endpoint === right.endpoint &&
    left.method === right.method &&
    left.committed_at === right.committed_at &&
    left.outcome === right.outcome;
}

export function isExactArchiveReceipt(
  actual: ReceiptArchiveReceipt | undefined,
  expected: ReceiptArchiveReceipt
): actual is ReceiptArchiveReceipt {
  return !!actual &&
    actual.txId === expected.txId &&
    actual.actorId === expected.actorId &&
    actual.fingerprint === expected.fingerprint &&
    actual.endpoint === expected.endpoint &&
    actual.method === expected.method &&
    actual.baseRevision === expected.baseRevision &&
    actual.committedAt === expected.committedAt &&
    actual.outcome === expected.outcome;
}

/**
 * Orchestrates archive replay/readback and the caller's atomic durable acknowledgement.
 * It intentionally does not load an addon, open paths, start a service, or mutate the
 * RecursiveEarthStore. The archive and persistence ports must be supplied by a separately
 * qualified lifecycle/store adapter.
 */
export class NativeReceiptOutboxDrainer {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly archive: NativeReceiptArchivePort,
    private readonly persistence: ReceiptOutboxDrainPersistence
  ) {}

  drain(options: ReceiptOutboxDrainOptions = {}): Promise<ReceiptOutboxDrainResult> {
    const limit = options.limit ?? 64;
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 512) {
      return Promise.reject(new Error("receipt_outbox_drain_limit_invalid"));
    }
    const run = this.tail.then(
      () => this.drainExclusive(limit),
      () => this.drainExclusive(limit)
    );
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async drainExclusive(limit: number): Promise<ReceiptOutboxDrainResult> {
    const initial = await this.persistence.readSnapshot();
    const initialOutbox = initial.receipt_outbox ?? {};
    assertReceiptOutboxMatchesAuthoritativeReceipts(initialOutbox, initial.offline_tx_receipts);
    const candidates = listPendingReceiptOutbox(initialOutbox, limit);
    const items: ReceiptOutboxDrainItem[] = [];

    for (const candidate of candidates) {
      // Re-read before each append so a stale batch cannot archive an entry whose
      // authoritative identity or pending state changed after the initial snapshot.
      const current = await this.persistence.readSnapshot();
      const currentOutbox = current.receipt_outbox ?? {};
      assertReceiptOutboxMatchesAuthoritativeReceipts(currentOutbox, current.offline_tx_receipts);
      const pending = currentOutbox[candidate.tx_id];
      if (!pending) continue;
      if (!samePendingEntry(pending, candidate)) {
        throw new Error("receipt_outbox_pending_entry_changed");
      }

      const archiveReceipt = toReceiptArchiveRecord(pending);
      const archiveResult = await this.archive.append(archiveReceipt);
      if (archiveResult !== "committed" && archiveResult !== "replayed") {
        throw new Error("receipt_archive_append_result_invalid");
      }

      // Always perform an independent readback, including after a replay or an
      // ambiguous append acknowledgement. No outbox removal precedes this check.
      const readback = await this.archive.lookup(pending.tx_id);
      if (!isExactArchiveReceipt(readback, archiveReceipt)) {
        throw new Error("receipt_archive_readback_mismatch");
      }

      const acknowledged = acknowledgeReceiptOutboxEntry(
        currentOutbox,
        pending.tx_id,
        readback
      );
      const commitResult = await this.persistence.commitAcknowledgement({
        tx_id: pending.tx_id,
        expected_entry: pending,
        next_outbox: acknowledged.outbox,
        acknowledgement: acknowledged.acknowledgement
      });
      if (commitResult === "conflict") {
        throw new Error("receipt_outbox_acknowledgement_conflict");
      }
      if (commitResult !== "committed" && commitResult !== "already_committed") {
        throw new Error("receipt_outbox_acknowledgement_result_invalid");
      }
      items.push({
        tx_id: pending.tx_id,
        archive_result: archiveResult,
        acknowledgement_result: commitResult,
        archive_receipt_sha256: acknowledged.acknowledgement.archive_receipt_sha256
      });
    }

    return {
      considered: candidates.length,
      acknowledged: items.length,
      items
    };
  }
}
