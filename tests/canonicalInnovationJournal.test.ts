import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  CanonicalInnovationJournal,
  CanonicalJournalError,
  EMPTY_CANONICAL_JOURNAL_HEAD,
  type CanonicalJournalStorage,
} from "../server/innovationEngine/canonicalJournal.ts";
import { RecursiveEarthStore } from "../server/store.ts";
import { createNativeStoreTestDependencies } from "./helpers/nativeStoreTestDependencies.ts";

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

class MemoryJournalStorage implements CanonicalJournalStorage {
  bytes: Buffer | null = null;
  conflictOnce = false;

  readCanonicalJournalBytes(): Buffer | null {
    return this.bytes ? Buffer.from(this.bytes) : null;
  }

  commitCanonicalJournalBytes(bytes: Buffer, expectedCurrentSha256: string | null): void {
    if (this.conflictOnce) {
      this.conflictOnce = false;
      const error = Object.assign(new Error("injected compare-and-swap conflict"), { code: "CONFLICT" });
      throw error;
    }
    if (expectedCurrentSha256 === null ? this.bytes !== null :
        !this.bytes || sha256(this.bytes) !== expectedCurrentSha256) {
      throw Object.assign(new Error("compare-and-swap conflict"), { code: "CONFLICT" });
    }
    this.bytes = Buffer.from(bytes);
  }
}

test("canonical journal appends a bounded hash-chained event and idempotently replays the exact operation", async () => {
  const storage = new MemoryJournalStorage();
  const journal = new CanonicalInnovationJournal(storage);
  const command = {
    operationId: "op-001",
    idempotencyKey: "idem-001",
    eventType: "TASK.CREATED",
    payload: { task_id: "task-1", metadata: { priority: 2 } },
    actor: "owner:fixture",
    occurredAt: "2026-12-27T09:00:00.000Z",
  };
  const first = await journal.appendDurably(command);
  const replay = await journal.appendDurably(command);
  assert.equal(first.outcome, "committed");
  assert.equal(replay.outcome, "replayed");
  assert.deepEqual(replay.event, first.event);
  const snapshot = await journal.readSnapshot();
  assert.equal(snapshot.events.length, 1);
  assert.equal(snapshot.events[0].sequence, 1);
  assert.equal(snapshot.events[0].previous_hash, EMPTY_CANONICAL_JOURNAL_HEAD);
  assert.equal(snapshot.head_hash, first.event?.event_hash);
});

test("canonical journal rejects idempotency-key reuse with different request content", async () => {
  const journal = new CanonicalInnovationJournal(new MemoryJournalStorage());
  await journal.appendDurably({
    operationId: "op-002", idempotencyKey: "idem-002", eventType: "TASK.QUEUED",
    payload: { task_id: "task-2" }, actor: "agent-1",
  });
  await assert.rejects(journal.appendDurably({
    operationId: "op-003", idempotencyKey: "idem-002", eventType: "TASK.QUEUED",
    payload: { task_id: "different-task" }, actor: "agent-1",
  }), (error: unknown) => error instanceof CanonicalJournalError && error.code === "CONFLICT");
});

test("canonical journal retries a compare-and-swap conflict without losing the append", async () => {
  const storage = new MemoryJournalStorage();
  storage.conflictOnce = true;
  const journal = new CanonicalInnovationJournal(storage, 3);
  const result = await journal.appendDurably({
    operationId: "op-cas", idempotencyKey: "idem-cas", eventType: "TASK.TRIAGED",
    payload: { task_id: "task-cas" }, actor: "agent-2",
  });
  assert.equal(result.outcome, "committed");
  assert.equal((await journal.readSnapshot()).events.length, 1);
});

test("canonical journal rejects tampered, non-canonical, oversized and non-finite data", async () => {
  const storage = new MemoryJournalStorage();
  const journal = new CanonicalInnovationJournal(storage);
  await journal.appendDurably({
    operationId: "op-tamper", idempotencyKey: "idem-tamper", eventType: "TASK.CREATED",
    payload: { task_id: "task-tamper" }, actor: "owner:fixture",
  });
  const parsed = JSON.parse(storage.bytes!.toString("utf8"));
  parsed.events[0].payload.task_id = "tampered";
  storage.bytes = Buffer.from(JSON.stringify(parsed));
  await assert.rejects(journal.readSnapshot(), /digest_mismatch|hash_mismatch|not_canonical/);

  const invalid = new MemoryJournalStorage();
  invalid.bytes = Buffer.from('{"format_version":1,"events":[],"head_hash":"' + "0".repeat(64) + '","unexpected":true}');
  await assert.rejects(new CanonicalInnovationJournal(invalid).readSnapshot(), /schema_invalid/);

  await assert.rejects(journal.appendDurably({
    operationId: "op-nan", idempotencyKey: "idem-nan", eventType: "TASK.CREATED",
    payload: { value: Number.NaN }, actor: "owner:fixture",
  }), /non_finite/);
});

test("canonical restore requires the exact current head and never truncates an existing event prefix", async () => {
  const journal = new CanonicalInnovationJournal(new MemoryJournalStorage());
  const first = await journal.appendDurably({
    operationId: "op-restore-1", idempotencyKey: "idem-restore-1", eventType: "TASK.CREATED",
    payload: { task_id: "task-restore" }, actor: "owner:fixture",
  });
  const older = await journal.readSnapshot();
  await journal.appendDurably({
    operationId: "op-restore-2", idempotencyKey: "idem-restore-2", eventType: "TASK.QUEUED",
    payload: { task_id: "task-restore" }, actor: "agent-1",
  });
  const current = await journal.readSnapshot();
  await assert.rejects(journal.restoreSnapshot(older, current.head_hash), /would_truncate_history/);
  await assert.rejects(journal.restoreSnapshot(current, first.headHash), /head_conflict/);
  const restored = await journal.restoreSnapshot(current, current.head_hash);
  assert.equal(restored.headHash, current.head_hash);
  assert.equal((await journal.readSnapshot()).events.length, 2);
});

test("RecursiveEarthStore-backed journal survives close and fresh-store startup recovery", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-canonical-journal-store-"));
  const options = {
    dataFile: path.join(root, "recursive-earth-state.json"),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  let store = new RecursiveEarthStore(options);
  try {
    const journal = new CanonicalInnovationJournal(store);
    const receipt = await journal.appendDurably({
      operationId: "op-store-1", idempotencyKey: "idem-store-1", eventType: "TASK.CREATED",
      payload: { task_id: "task-store", source: "store-adapter" }, actor: "owner:fixture",
    });
    assert.equal(receipt.outcome, "committed");
    store.close();
    store = new RecursiveEarthStore(options);
    const reopened = new CanonicalInnovationJournal(store);
    const snapshot = await reopened.readSnapshot();
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].event_hash, receipt.event?.event_hash);
    assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), false);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fresh RecursiveEarthStore process recovers a journal append interrupted after durable transaction intent", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-canonical-journal-crash-"));
  const fixture = path.join(process.cwd(), "tests/fixtures/canonicalInnovationJournalCrashChild.ts");
  const crashed = spawnSync("bun", ["run", fixture], {
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, RE_CANONICAL_JOURNAL_CRASH_ROOT: root },
  });
  assert.equal(crashed.status, 86, `child must stop after durable intent publication: ${crashed.stderr}`);
  assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), true);
  const options = {
    dataFile: path.join(root, "recursive-earth-state.json"),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  const store = new RecursiveEarthStore(options);
  try {
    const snapshot = new CanonicalInnovationJournal(store);
    return snapshot.readSnapshot().then(result => {
      assert.equal(result.events.length, 1);
      assert.equal(result.events[0].operation_id, "op-crash-recovery");
      assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), false);
    });
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
