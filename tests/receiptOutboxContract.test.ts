import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_PENDING_RECEIPT_OUTBOX_ENTRIES,
  acknowledgeReceiptOutboxEntry,
  assertReceiptOutboxMatchesAuthoritativeReceipts,
  enqueueReceiptOutboxEntry,
  listPendingReceiptOutbox,
  toReceiptArchiveRecord,
  type OfflineReceiptIdentity,
  type ReceiptOutboxState
} from "../server/receiptArchive/receiptOutbox.ts";

const fingerprint = "a".repeat(64);
const committedAt = "2026-12-13T03:00:00.000Z";
function receipt(overrides: Partial<OfflineReceiptIdentity> = {}): OfflineReceiptIdentity {
  return {
    actor_id: "owner-1",
    request_fingerprint: fingerprint,
    base_revision: 7,
    endpoint: "/api/descendants",
    method: "POST",
    committed_at: committedAt,
    ...overrides
  };
}

test("outbox enqueue is immutable, bounded and idempotent for the exact receipt identity", () => {
  const initial: ReceiptOutboxState = {};
  const first = enqueueReceiptOutboxEntry(initial, "tx-1", receipt());
  assert.deepEqual(initial, {});
  assert.equal(Object.keys(first).length, 1);
  const replay = enqueueReceiptOutboxEntry(first, "tx-1", receipt());
  assert.deepEqual(replay, first);
  assert.notEqual(replay, first);
  assert.throws(
    () => enqueueReceiptOutboxEntry(first, "tx-1", receipt({ request_fingerprint: "b".repeat(64) })),
    /receipt_outbox_transaction_identity_conflict/
  );
});

test("outbox entry must reconcile to the authoritative offline_tx_receipts identity", () => {
  const entry = enqueueReceiptOutboxEntry({}, "tx-1", receipt());
  assert.equal(assertReceiptOutboxMatchesAuthoritativeReceipts(entry, { "tx-1": receipt() }), 1);
  assert.throws(
    () => assertReceiptOutboxMatchesAuthoritativeReceipts(entry, {}),
    /receipt_outbox_missing_authoritative_receipt/
  );
  assert.throws(
    () => assertReceiptOutboxMatchesAuthoritativeReceipts(entry, {
      "tx-1": receipt({ endpoint: "/api/other" })
    }),
    /receipt_outbox_authoritative_identity_mismatch/
  );
});

test("archive record conversion preserves every identity field and applied outcome", () => {
  const entry = enqueueReceiptOutboxEntry({}, "tx-1", receipt())["tx-1"];
  assert.deepEqual(toReceiptArchiveRecord(entry), {
    txId: "tx-1",
    actorId: "owner-1",
    fingerprint,
    endpoint: "/api/descendants",
    method: "POST",
    baseRevision: 7,
    committedAt,
    outcome: "applied"
  });
});

test("outbox acknowledgement requires exact verified archive readback and a digest", () => {
  const entry = enqueueReceiptOutboxEntry({}, "tx-1", receipt());
  const archiveRecord = toReceiptArchiveRecord(entry["tx-1"]);
  const digest = "c".repeat(64);
  assert.throws(
    () => acknowledgeReceiptOutboxEntry(entry, "tx-1", { ...archiveRecord, actorId: "other" }, digest),
    /receipt_outbox_archive_readback_mismatch/
  );
  assert.throws(
    () => acknowledgeReceiptOutboxEntry(entry, "tx-1", archiveRecord, "invalid"),
    /receipt_outbox_archive_digest_invalid/
  );
  const acknowledged = acknowledgeReceiptOutboxEntry(entry, "tx-1", archiveRecord, digest);
  assert.deepEqual(acknowledged, {});
  assert.deepEqual(entry["tx-1"], {
    tx_id: "tx-1",
    ...receipt(),
    outcome: "applied"
  });
});

test("pending replay order is deterministic and caller limit is bounded", () => {
  const state = enqueueReceiptOutboxEntry(
    enqueueReceiptOutboxEntry({}, "tx-b", receipt({ committed_at: "2026-12-13T03:00:02.000Z" })),
    "tx-a",
    receipt({ committed_at: "2026-12-13T03:00:01.000Z" })
  );
  assert.deepEqual(listPendingReceiptOutbox(state).map(entry => entry.tx_id), ["tx-a", "tx-b"]);
  assert.deepEqual(listPendingReceiptOutbox(state, 1).map(entry => entry.tx_id), ["tx-a"]);
  assert.throws(() => listPendingReceiptOutbox(state, MAX_PENDING_RECEIPT_OUTBOX_ENTRIES + 1), /receipt_outbox_limit_invalid/);
});

test("outbox refuses capacity overflow before a caller can persist a mutation", () => {
  let state: ReceiptOutboxState = {};
  for (let index = 0; index < MAX_PENDING_RECEIPT_OUTBOX_ENTRIES; index++) {
    state = enqueueReceiptOutboxEntry(state, `tx-${index}`, receipt());
  }
  assert.equal(Object.keys(state).length, MAX_PENDING_RECEIPT_OUTBOX_ENTRIES);
  assert.throws(
    () => enqueueReceiptOutboxEntry(state, "tx-overflow", receipt()),
    /receipt_outbox_capacity_exceeded/
  );
});

test("invalid receipt identity and missing acknowledgement fail closed", () => {
  assert.throws(
    () => enqueueReceiptOutboxEntry({}, "tx-1", receipt({ request_fingerprint: "not-a-digest" })),
    /receipt_outbox_identity_invalid/
  );
  assert.throws(
    () => enqueueReceiptOutboxEntry({}, "tx-1", receipt({ committed_at: "yesterday" })),
    /receipt_outbox_timestamp_not_canonical/
  );
  assert.throws(
    () => acknowledgeReceiptOutboxEntry({}, "tx-1", {
      txId: "tx-1", actorId: "owner-1", fingerprint, endpoint: "/api/descendants",
      method: "POST", baseRevision: 7, committedAt, outcome: "applied"
    }, "c".repeat(64)),
    /receipt_outbox_entry_missing/
  );
});
