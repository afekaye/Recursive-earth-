import assert from "node:assert/strict";
import test from "node:test";
import {
  enqueueReceiptOutboxEntry,
  type OfflineReceiptIdentity,
  type ReceiptArchiveReceipt,
  type ReceiptOutboxState
} from "../server/receiptArchive/receiptOutbox.ts";
import {
  NativeReceiptOutboxDrainer,
  type ReceiptOutboxAcknowledgementCommit,
  type ReceiptOutboxDrainPersistence,
  type ReceiptOutboxDrainSnapshot
} from "../server/receiptArchive/nativeReceiptOutboxDrainer.ts";

const identity: OfflineReceiptIdentity = {
  actor_id: "owner-1",
  request_fingerprint: "a".repeat(64),
  base_revision: 9,
  endpoint: "/api/descendants",
  method: "POST",
  committed_at: "2026-12-13T04:00:00.000Z"
};

class FakeArchive {
  records = new Map<string, ReceiptArchiveReceipt>();
  appendCalls = 0;
  failAfterCommitOnce = false;
  failBeforeCommitOnce = false;
  readbackOverride?: (receipt: ReceiptArchiveReceipt | undefined) => ReceiptArchiveReceipt | undefined;

  async append(receipt: ReceiptArchiveReceipt): Promise<"committed" | "replayed"> {
    this.appendCalls++;
    if (this.failBeforeCommitOnce) {
      this.failBeforeCommitOnce = false;
      throw new Error("simulated_append_failure_before_publication");
    }
    const existing = this.records.get(receipt.txId);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(receipt)) throw new Error("conflict_review");
      return "replayed";
    }
    this.records.set(receipt.txId, { ...receipt });
    if (this.failAfterCommitOnce) {
      this.failAfterCommitOnce = false;
      throw new Error("simulated_lost_append_ack");
    }
    return "committed";
  }

  async lookup(txId: string): Promise<ReceiptArchiveReceipt | undefined> {
    const record = this.records.get(txId);
    return this.readbackOverride ? this.readbackOverride(record && { ...record }) : record && { ...record };
  }
}

class FakePersistence implements ReceiptOutboxDrainPersistence {
  snapshot: ReceiptOutboxDrainSnapshot;
  acknowledgements = new Map<string, string>();
  commits: ReceiptOutboxAcknowledgementCommit[] = [];
  forceConflict = false;
  failAfterCommitOnce = false;

  constructor(outbox: ReceiptOutboxState) {
    this.snapshot = { receipt_outbox: outbox, offline_tx_receipts: { ...Object.fromEntries(
      Object.entries(outbox).map(([txId, entry]) => [txId, {
        actor_id: entry.actor_id,
        request_fingerprint: entry.request_fingerprint,
        base_revision: entry.base_revision,
        endpoint: entry.endpoint,
        method: entry.method,
        committed_at: entry.committed_at
      }])
    ) } };
  }

  async readSnapshot(): Promise<ReceiptOutboxDrainSnapshot> {
    return structuredClone(this.snapshot);
  }

  async commitAcknowledgement(commit: ReceiptOutboxAcknowledgementCommit) {
    this.commits.push(structuredClone(commit));
    if (this.forceConflict) return "conflict" as const;
    const current = this.snapshot.receipt_outbox?.[commit.tx_id];
    if (!current) {
      return this.acknowledgements.get(commit.tx_id) === commit.acknowledgement.archive_receipt_sha256
        ? "already_committed" as const
        : "conflict" as const;
    }
    if (JSON.stringify(current) !== JSON.stringify(commit.expected_entry)) return "conflict" as const;
    this.snapshot = {
      ...this.snapshot,
      receipt_outbox: structuredClone(commit.next_outbox)
    };
    this.acknowledgements.set(commit.tx_id, commit.acknowledgement.archive_receipt_sha256);
    if (this.failAfterCommitOnce) {
      this.failAfterCommitOnce = false;
      throw new Error("simulated_lost_acknowledgement_commit_response");
    }
    return "committed" as const;
  }
}

function outbox(txId = "tx-1") {
  return enqueueReceiptOutboxEntry({}, txId, identity);
}

test("drainer appends, independently reads back exact receipt, then durably acknowledges", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  const result = await new NativeReceiptOutboxDrainer(archive, persistence).drain();

  assert.equal(result.acknowledged, 1);
  assert.equal(result.items[0].archive_result, "committed");
  assert.deepEqual(persistence.snapshot.receipt_outbox, {});
  assert.equal(persistence.acknowledgements.get("tx-1"), result.items[0].archive_receipt_sha256);
  assert.equal(persistence.commits.length, 1);
});

test("lost append acknowledgement is recovered by idempotent replay and exact readback", async () => {
  const archive = new FakeArchive();
  archive.failAfterCommitOnce = true;
  const persistence = new FakePersistence(outbox());
  const drainer = new NativeReceiptOutboxDrainer(archive, persistence);

  await assert.rejects(drainer.drain(), /simulated_lost_append_ack/);
  assert.equal(Object.keys(persistence.snapshot.receipt_outbox ?? {}).length, 1);
  const retry = await drainer.drain();

  assert.equal(retry.items[0].archive_result, "replayed");
  assert.equal(retry.acknowledged, 1);
  assert.deepEqual(persistence.snapshot.receipt_outbox, {});
  assert.equal(archive.appendCalls, 2);
});

test("readback mismatch never acknowledges or removes the pending outbox entry", async () => {
  const archive = new FakeArchive();
  archive.readbackOverride = record => record && { ...record, committedAt: "2026-12-13T04:00:01.000Z" };
  const persistence = new FakePersistence(outbox());

  await assert.rejects(
    new NativeReceiptOutboxDrainer(archive, persistence).drain(),
    /receipt_archive_readback_mismatch/
  );
  assert.equal(Object.keys(persistence.snapshot.receipt_outbox ?? {}).length, 1);
  assert.equal(persistence.commits.length, 0);
});

test("archive identity conflict leaves the outbox pending for review", async () => {
  const archive = new FakeArchive();
  archive.records.set("tx-1", {
    txId: "tx-1", actorId: "different-actor", fingerprint: identity.request_fingerprint,
    endpoint: identity.endpoint, method: identity.method, baseRevision: identity.base_revision,
    committedAt: identity.committed_at, outcome: "applied"
  });
  const persistence = new FakePersistence(outbox());

  await assert.rejects(new NativeReceiptOutboxDrainer(archive, persistence).drain(), /conflict_review/);
  assert.equal(Object.keys(persistence.snapshot.receipt_outbox ?? {}).length, 1);
  assert.equal(persistence.commits.length, 0);
});

test("acknowledgement persistence conflict fails closed after archive readback", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  persistence.forceConflict = true;

  await assert.rejects(
    new NativeReceiptOutboxDrainer(archive, persistence).drain(),
    /receipt_outbox_acknowledgement_conflict/
  );
  assert.equal(Object.keys(persistence.snapshot.receipt_outbox ?? {}).length, 1);
  assert.equal(archive.records.size, 1);
});

test("same drainer serializes overlapping drain calls and acknowledges once", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  const drainer = new NativeReceiptOutboxDrainer(archive, persistence);

  const [first, second] = await Promise.all([drainer.drain(), drainer.drain()]);
  assert.equal(first.acknowledged + second.acknowledged, 1);
  assert.equal(persistence.commits.length, 1);
  assert.equal(archive.appendCalls, 1);
});


test("independent drainers converge through archive replay and atomic acknowledgement CAS", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  const firstDrainer = new NativeReceiptOutboxDrainer(archive, persistence);
  const secondDrainer = new NativeReceiptOutboxDrainer(archive, persistence);

  const results = await Promise.all([firstDrainer.drain(), secondDrainer.drain()]);
  assert.equal(results.reduce((sum, result) => sum + result.acknowledged, 0), 2);
  assert.equal(persistence.commits.length, 2);
  assert.equal(persistence.acknowledgements.size, 1);
  assert.deepEqual(persistence.snapshot.receipt_outbox, {});
});

test("drainer rechecks authoritative receipt state before archive append", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  persistence.snapshot = {
    ...persistence.snapshot,
    offline_tx_receipts: {
      ...persistence.snapshot.offline_tx_receipts,
      "tx-1": { ...identity, request_fingerprint: "b".repeat(64) }
    }
  };

  await assert.rejects(
    new NativeReceiptOutboxDrainer(archive, persistence).drain(),
    /receipt_outbox_authoritative_identity_mismatch/
  );
  assert.equal(archive.appendCalls, 0);
});

test("drain limit is bounded and zero performs no archive operations", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  const drainer = new NativeReceiptOutboxDrainer(archive, persistence);

  assert.equal((await drainer.drain({ limit: 0 })).considered, 0);
  await assert.rejects(drainer.drain({ limit: 513 }), /receipt_outbox_drain_limit_invalid/);
  assert.equal(archive.appendCalls, 0);
});


test("append failure before publication preserves pending receipt for retry", async () => {
  const archive = new FakeArchive();
  archive.failBeforeCommitOnce = true;
  const persistence = new FakePersistence(outbox());
  const drainer = new NativeReceiptOutboxDrainer(archive, persistence);

  await assert.rejects(drainer.drain(), /simulated_append_failure_before_publication/);
  assert.equal(archive.records.size, 0);
  assert.equal(Object.keys(persistence.snapshot.receipt_outbox ?? {}).length, 1);
  assert.equal(persistence.commits.length, 0);

  const retry = await drainer.drain();
  assert.equal(retry.acknowledged, 1);
  assert.equal(archive.records.size, 1);
  assert.deepEqual(persistence.snapshot.receipt_outbox, {});
});

test("lost acknowledgement-commit response leaves durable ack authoritative after drainer restart", async () => {
  const archive = new FakeArchive();
  const persistence = new FakePersistence(outbox());
  persistence.failAfterCommitOnce = true;
  const firstProcess = new NativeReceiptOutboxDrainer(archive, persistence);

  await assert.rejects(firstProcess.drain(), /simulated_lost_acknowledgement_commit_response/);
  assert.deepEqual(persistence.snapshot.receipt_outbox, {});
  const durableAcknowledgement = persistence.acknowledgements.get("tx-1");
  assert.match(durableAcknowledgement ?? "", /^[a-f0-9]{64}$/);

  // Reconstruct the adapter state as a new process would after reading durable storage.
  const restartedPersistence = new FakePersistence({});
  restartedPersistence.snapshot = structuredClone(persistence.snapshot);
  restartedPersistence.acknowledgements = new Map(persistence.acknowledgements);
  const restartedDrainer = new NativeReceiptOutboxDrainer(archive, restartedPersistence);
  const retry = await restartedDrainer.drain();

  assert.equal(retry.considered, 0);
  assert.equal(retry.acknowledged, 0);
  assert.equal(archive.appendCalls, 1);
  assert.equal(restartedPersistence.acknowledgements.get("tx-1"), durableAcknowledgement);
  assert.deepEqual(restartedPersistence.snapshot.receipt_outbox, {});
});
