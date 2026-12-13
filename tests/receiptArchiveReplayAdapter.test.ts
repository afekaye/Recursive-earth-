import assert from "node:assert/strict";
import test from "node:test";
import {
  enqueueReceiptOutboxEntry,
  type OfflineReceiptIdentity,
  type ReceiptArchiveReceipt,
  type ReceiptOutboxState,
} from "../server/receiptArchive/receiptOutbox.ts";
import {
  drainReceiptArchiveOutbox,
  type ReceiptArchiveAcknowledgementCommit,
  type ReceiptArchiveDrainDependencies,
  type ReceiptArchiveDrainSnapshot,
} from "../server/receiptArchive/replayAdapter.ts";

const authoritative: OfflineReceiptIdentity = {
  actor_id: "owner-1",
  request_fingerprint: "a".repeat(64),
  base_revision: 9,
  endpoint: "/api/descendants",
  method: "POST",
  committed_at: "2026-12-13T04:00:00.000Z",
};
const txId = "adapter-tx-1";

function archiveReceipt(): ReceiptArchiveReceipt {
  return {
    txId,
    actorId: authoritative.actor_id,
    fingerprint: authoritative.request_fingerprint,
    endpoint: authoritative.endpoint,
    method: authoritative.method,
    baseRevision: authoritative.base_revision,
    committedAt: authoritative.committed_at,
    outcome: "applied",
  };
}

function fixture(options: {
  append?: (receipt: ReceiptArchiveReceipt) => Promise<"committed" | "replayed">;
  lookup?: (txId: string) => Promise<ReceiptArchiveReceipt | undefined>;
  beforeCommit?: (commit: ReceiptArchiveAcknowledgementCommit) => void;
} = {}) {
  const initialOutbox = enqueueReceiptOutboxEntry({}, txId, authoritative);
  const snapshot: ReceiptArchiveDrainSnapshot = {
    receipt_outbox: initialOutbox,
    offline_tx_receipts: { [txId]: { ...authoritative } },
  };
  const archive = new Map<string, ReceiptArchiveReceipt>();
  const acknowledgements = new Map<string, string>();
  let appendCalls = 0;
  let leaseTail = Promise.resolve();
  let fencing = 0;

  const dependencies: ReceiptArchiveDrainDependencies = {
    withDrainLease: async (work) => {
      let release!: () => void;
      const prior = leaseTail;
      leaseTail = new Promise<void>((resolve) => { release = resolve; });
      await prior;
      const token = String(++fencing);
      try { return await work(token); }
      finally { release(); }
    },
    loadSnapshot: async () => ({
      receipt_outbox: { ...snapshot.receipt_outbox },
      offline_tx_receipts: { ...snapshot.offline_tx_receipts },
    }),
    archive: {
      append: async (record) => {
        appendCalls += 1;
        if (options.append) return options.append(record);
        const prior = archive.get(record.txId);
        if (prior) return "replayed";
        archive.set(record.txId, record);
        return "committed";
      },
      lookup: async (id) => {
        if (options.lookup) return options.lookup(id);
        return archive.get(id);
      },
    },
    commitAcknowledgement: async (commit) => {
      options.beforeCommit?.(commit);
      if (commit.fencing_token !== String(fencing)) {
        throw new Error("stale_fencing_token");
      }
      const current = snapshot.receipt_outbox[commit.tx_id];
      if (!current) {
        const prior = acknowledgements.get(commit.tx_id);
        if (prior === commit.acknowledgement.archive_receipt_sha256) return "already_committed";
        throw new Error("acknowledgement_state_conflict");
      }
      assert.deepEqual(current, commit.expected_outbox_entry);
      assert.deepEqual(
        snapshot.offline_tx_receipts[commit.tx_id],
        commit.expected_authoritative_receipt
      );
      snapshot.receipt_outbox = commit.next_outbox;
      acknowledgements.set(
        commit.tx_id,
        commit.acknowledgement.archive_receipt_sha256
      );
      return "committed";
    },
  };

  return {
    dependencies,
    snapshot,
    archive,
    acknowledgements,
    get appendCalls() { return appendCalls; },
  };
}

test("adapter appends, verifies exact readback, then durably acknowledges", async () => {
  const f = fixture();
  const result = await drainReceiptArchiveOutbox(f.dependencies);
  assert.deepEqual(result, {
    examined: 1,
    appended: 1,
    replayed: 0,
    acknowledged: 1,
    last_acknowledged_tx_id: txId,
  });
  assert.deepEqual(f.snapshot.receipt_outbox, {});
  assert.deepEqual(f.snapshot.offline_tx_receipts[txId], authoritative);
  assert.match(f.acknowledgements.get(txId) || "", /^[a-f0-9]{64}$/);
});

test("lost acknowledgement after archive append replays idempotently and verifies before ack", async () => {
  let failReadback = true;
  const f = fixture({
    lookup: async (id) => {
      if (failReadback) {
        failReadback = false;
        throw new Error("simulated_lost_readback");
      }
      return f.archive.get(id);
    },
  });

  await assert.rejects(drainReceiptArchiveOutbox(f.dependencies), /simulated_lost_readback/);
  assert.ok(f.snapshot.receipt_outbox[txId], "outbox remains pending after uncertain readback");
  assert.equal(f.acknowledgements.has(txId), false);

  const retry = await drainReceiptArchiveOutbox(f.dependencies);
  assert.equal(retry.replayed, 1, "retry must recognize the already-published receipt");
  assert.equal(retry.acknowledged, 1);
  assert.deepEqual(f.snapshot.receipt_outbox, {});
});

test("ambiguous append publication remains pending and retry resolves through idempotent append", async () => {
  let first = true;
  const f = fixture({
    append: async (record) => {
      if (first) {
        first = false;
        f.archive.set(record.txId, record);
        throw new Error("ambiguous_publish_result");
      }
      return f.archive.has(record.txId) ? "replayed" : "committed";
    },
  });

  await assert.rejects(drainReceiptArchiveOutbox(f.dependencies), /ambiguous_publish_result/);
  assert.ok(f.snapshot.receipt_outbox[txId]);
  const retry = await drainReceiptArchiveOutbox(f.dependencies);
  assert.equal(retry.replayed, 1);
  assert.equal(retry.acknowledged, 1);
});

test("readback mismatch fails closed without removing the authoritative receipt or outbox entry", async () => {
  const f = fixture({
    lookup: async () => ({ ...archiveReceipt(), actorId: "different-actor" }),
  });
  await assert.rejects(
    drainReceiptArchiveOutbox(f.dependencies),
    /receipt_outbox_archive_readback_mismatch/
  );
  assert.ok(f.snapshot.receipt_outbox[txId]);
  assert.deepEqual(f.snapshot.offline_tx_receipts[txId], authoritative);
  assert.equal(f.acknowledgements.has(txId), false);
});

test("missing or mismatched authoritative receipt prevents archive append", async () => {
  const f = fixture();
  delete f.snapshot.offline_tx_receipts[txId];
  await assert.rejects(
    drainReceiptArchiveOutbox(f.dependencies),
    /receipt_outbox_missing_authoritative_receipt/
  );
  assert.equal(f.appendCalls, 0);

  f.snapshot.offline_tx_receipts[txId] = {
    ...authoritative,
    endpoint: "/api/different",
  };
  await assert.rejects(
    drainReceiptArchiveOutbox(f.dependencies),
    /receipt_outbox_authoritative_identity_mismatch/
  );
  assert.equal(f.appendCalls, 0);
});

test("concurrent drain callers are fenced; only one publishes and acknowledges the item", async () => {
  const f = fixture();
  const [left, right] = await Promise.all([
    drainReceiptArchiveOutbox(f.dependencies),
    drainReceiptArchiveOutbox(f.dependencies),
  ]);
  assert.equal(left.acknowledged + right.acknowledged, 1);
  assert.equal(left.examined + right.examined, 1);
  assert.equal(f.appendCalls, 1);
  assert.deepEqual(f.snapshot.receipt_outbox, {});
  assert.equal(f.acknowledgements.has(txId), true);
});

test("invalid limits and missing cross-process fencing fail closed", async () => {
  const f = fixture();
  await assert.rejects(
    drainReceiptArchiveOutbox(f.dependencies, 513),
    /receipt_archive_drain_limit_invalid/
  );
  const incomplete = {
    ...f.dependencies,
    withDrainLease: async <T>(work: (token: string) => Promise<T>): Promise<T> => work(""),
  };
  await assert.rejects(
    drainReceiptArchiveOutbox(incomplete),
    /receipt_archive_drain_fencing_token_invalid/
  );
});

test("failed durable acknowledgement leaves pending work for safe replay", async () => {
  const f = fixture({
    beforeCommit: () => { throw new Error("simulated_ack_commit_failure"); },
  });
  await assert.rejects(
    drainReceiptArchiveOutbox(f.dependencies),
    /simulated_ack_commit_failure/
  );
  assert.ok(f.snapshot.receipt_outbox[txId]);
  assert.deepEqual(f.snapshot.offline_tx_receipts[txId], authoritative);
  assert.equal(f.acknowledgements.has(txId), false);
});
