import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createHash } from "node:crypto";
import { beginOperation, inspectOperations, transitionOperation, MAX_OPERATION_JOURNAL_BYTES } from "./helpers/operationIntentJournal.mjs";

const helper = path.resolve("tests/helpers/operationIntentJournal.mjs");
const fingerprint = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-operation-intent-"));
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}
const input = (key = "request-1", payload: unknown = { amount: 5 }, principalId = "principal-a", operationNamespace = "backup.create") => ({
  principalId, operationNamespace, idempotencyKey: key, fingerprint: fingerprint(payload)
});

test("same principal, namespace, key and fingerprint replays the same operation", async () => {
  const f = await fixture();
  try {
    const first = await beginOperation(f.root, input());
    const replay = await beginOperation(f.root, input());
    assert.equal(first.phase, "ACCEPTED");
    assert.equal(first.replay, false);
    assert.equal(replay.replay, true);
    assert.equal(replay.operationId, first.operationId);
    assert.equal((await inspectOperations(f.root)).recordCount, 1);
  } finally { await f.close(); }
});

test("same key with changed fingerprint conflicts without appending", async () => {
  const f = await fixture();
  try {
    await beginOperation(f.root, input());
    await assert.rejects(beginOperation(f.root, input("request-1", { amount: 6 })), /idempotency_conflict/);
    assert.equal((await inspectOperations(f.root)).recordCount, 1);
  } finally { await f.close(); }
});

test("new key with identical payload creates a distinct intentional operation", async () => {
  const f = await fixture();
  try {
    const a = await beginOperation(f.root, input("key-a"));
    const b = await beginOperation(f.root, input("key-b"));
    assert.notEqual(a.operationId, b.operationId);
    assert.equal((await inspectOperations(f.root)).operations.length, 2);
  } finally { await f.close(); }
});

test("principal and operation namespace scope idempotency independently", async () => {
  const f = await fixture();
  try {
    const a = await beginOperation(f.root, input("same"));
    const b = await beginOperation(f.root, input("same", { amount: 5 }, "principal-b"));
    const c = await beginOperation(f.root, input("same", { amount: 5 }, "principal-a", "audit.archive"));
    assert.notEqual(a.operationId, b.operationId);
    assert.notEqual(a.operationId, c.operationId);
  } finally { await f.close(); }
});

test("generation and artifact-role bindings are immutable across replay and transitions", async () => {
  const f = await fixture();
  try {
    const bound = {
      ...input("bound-key"),
      expectedGeneration: 41,
      artifactBindings: [
        { role: "primary-state", sha256: "a".repeat(64), size: 1200 },
        { role: "last-good-state", sha256: "b".repeat(64), size: 1198 }
      ]
    };
    const first = await beginOperation(f.root, bound);
    assert.equal(first.expectedGeneration, 41);
    assert.deepEqual(first.artifactBindings.map((item: { role: string }) => item.role), ["last-good-state", "primary-state"]);
    const replay = await beginOperation(f.root, { ...bound, artifactBindings: [...bound.artifactBindings].reverse() });
    assert.equal(replay.operationId, first.operationId, "binding order is canonicalized");
    await assert.rejects(beginOperation(f.root, { ...bound, expectedGeneration: 42 }), /idempotency_conflict/);
    await assert.rejects(beginOperation(f.root, {
      ...bound,
      artifactBindings: [{ role: "primary-state", sha256: "c".repeat(64), size: 1200 }]
    }), /idempotency_conflict/);
    await transitionOperation(f.root, first.operationId, "PREPARED");
    const snapshot = await inspectOperations(f.root);
    const current = snapshot.operations[0] as typeof first;
    assert.equal(current.expectedGeneration, 41);
    assert.deepEqual(current.artifactBindings, first.artifactBindings);
  } finally { await f.close(); }
});

test("invalid generation or artifact bindings fail before journal mutation", async () => {
  const f = await fixture();
  try {
    await assert.rejects(beginOperation(f.root, { ...input(), expectedGeneration: -1 }), /invalid_intent/);
    await assert.rejects(beginOperation(f.root, {
      ...input(), artifactBindings: [{ role: "primary-state", sha256: "z".repeat(64), size: 1 }]
    }), /invalid_intent/);
    assert.equal((await inspectOperations(f.root)).recordCount, 0);
  } finally { await f.close(); }
});

test("phase transitions are monotonic and COMMITTED receipt is replayable", async () => {
  const f = await fixture();
  try {
    const op = await beginOperation(f.root, input());
    await transitionOperation(f.root, op.operationId, "PREPARED");
    await transitionOperation(f.root, op.operationId, "COMMIT_DECIDED");
    const receipt = { outcome: "committed", artifactSha256: "a".repeat(64), generation: 7 };
    await transitionOperation(f.root, op.operationId, "COMMITTED", receipt);
    const replay = await beginOperation(f.root, input());
    assert.equal(replay.phase, "COMMITTED");
    assert.deepEqual(replay.receipt, receipt);
    await assert.rejects(transitionOperation(f.root, op.operationId, "PREPARED"), /phase_transition_invalid/);
  } finally { await f.close(); }
});

test("concurrent same-key callers serialize and create exactly one intent", async () => {
  const f = await fixture();
  try {
    const results = await Promise.all(Array.from({ length: 12 }, () => beginOperation(f.root, input("concurrent"))));
    assert.equal(new Set(results.map(r => r.operationId)).size, 1);
    assert.equal(results.filter(r => !r.replay).length, 1);
    assert.equal((await inspectOperations(f.root)).recordCount, 1);
  } finally { await f.close(); }
});

test("new process resumes the durable operation after a simulated process exit at COMMIT_DECIDED", async () => {
  const f = await fixture();
  try {
    const code = `import {pathToFileURL} from "node:url";
const m = await import(pathToFileURL(process.argv[1]));
const payload = {principalId:"principal-a",operationNamespace:"backup.create",idempotencyKey:"restart-key",fingerprint:"${fingerprint({amount:9})}"};
const op = await m.beginOperation(process.argv[2], payload);
await m.transitionOperation(process.argv[2], op.operationId, "PREPARED");
await m.transitionOperation(process.argv[2], op.operationId, "COMMIT_DECIDED");
process.exit(23);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, helper, f.root], { stdio: "ignore" });
    const exit = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    assert.equal(exit, 23);
    const replay = await beginOperation(f.root, input("restart-key", { amount: 9 }));
    assert.equal(replay.phase, "COMMIT_DECIDED");
    assert.equal(replay.replay, true);
    assert.equal((await inspectOperations(f.root)).recordCount, 3);
  } finally { await f.close(); }
});

test("torn tail and checksum corruption fail closed without rewriting evidence", async () => {
  const f = await fixture();
  try {
    await beginOperation(f.root, input());
    const file = path.join(f.root, ".operation-intents.jsonl");
    const original = await readFile(file);
    await writeFile(file, Buffer.concat([original, Buffer.from("{torn")]));
    await assert.rejects(inspectOperations(f.root), /torn_tail/);
    await writeFile(file, original);
    const parsed = JSON.parse(original.toString("utf8").trim());
    parsed.payload.fingerprint = "b".repeat(64);
    await writeFile(file, Buffer.from(JSON.stringify(parsed) + "\n"));
    await assert.rejects(inspectOperations(f.root), /checksum_invalid/);
    assert.notEqual((await stat(file)).size, 0);
  } finally { await f.close(); }
});

test("oversized receipt is rejected before journal mutation", async () => {
  const f = await fixture();
  try {
    const op = await beginOperation(f.root, input());
    const before = (await stat(path.join(f.root, ".operation-intents.jsonl"))).size;
    await transitionOperation(f.root, op.operationId, "PREPARED");
    await transitionOperation(f.root, op.operationId, "COMMIT_DECIDED");
    const size = (await stat(path.join(f.root, ".operation-intents.jsonl"))).size;
    await assert.rejects(transitionOperation(f.root, op.operationId, "COMMITTED", { payload: "x".repeat(17 * 1024) }), /receipt_oversized/);
    assert.ok((await stat(path.join(f.root, ".operation-intents.jsonl"))).size > before);
    assert.equal((await stat(path.join(f.root, ".operation-intents.jsonl"))).size, size);
  } finally { await f.close(); }
});

test("journal refuses growth beyond its configured byte ceiling", async () => {
  const f = await fixture();
  try {
    let rejected = false;
    for (let i = 0; i < 300; i++) {
      try {
        const op = await beginOperation(f.root, input("capacity-" + i, { i }));
        await transitionOperation(f.root, op.operationId, "PREPARED");
        await transitionOperation(f.root, op.operationId, "COMMIT_DECIDED");
        await transitionOperation(f.root, op.operationId, "COMMITTED", { receipt: "x".repeat(12 * 1024) });
      } catch (error) {
        assert.match(error instanceof Error ? error.message : String(error), /journal_capacity_exceeded/);
        rejected = true;
        break;
      }
    }
    assert.equal(rejected, true);
    assert.ok((await stat(path.join(f.root, ".operation-intents.jsonl"))).size <= MAX_OPERATION_JOURNAL_BYTES);
    const snapshot = await inspectOperations(f.root);
    assert.ok(snapshot.recordCount > 0);
  } finally { await f.close(); }
});
