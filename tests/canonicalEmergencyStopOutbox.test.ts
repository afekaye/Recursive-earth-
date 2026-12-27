import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  CanonicalEmergencyStopOutbox,
  CanonicalEmergencyStopOutboxError,
  type EmergencyStopAcknowledgement,
  type EmergencyStopAcknowledgementVerifier,
  type EmergencyStopOutboxStorage,
} from "../server/innovationEngine/canonicalEmergencyStopOutbox.ts";
import { RecursiveEarthStore } from "../server/store.ts";
import { createNativeStoreTestDependencies } from "./helpers/nativeStoreTestDependencies.ts";

const privateKey = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 17)]),
  format: "der", type: "pkcs8",
});
const publicKey = createPublicKey(privateKey);
const AUTHORITY = { authorityId: "owner-authority", keyId: "owner-key", enabled: true, scopes: ["platform"] };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function command(index: number) {
  return {
    eventId: `stop-event-${index}`, operationId: `stop-operation-${index}`,
    idempotencyKey: `stop-idempotency-${index}`, scope: "platform" as const,
    severity: "critical" as const, reasonCode: "OWNER_EMERGENCY_STOP",
    reason: "Owner-directed emergency stop test event", actorId: "owner-actor", source: "owner-console",
    issuedAt: "2026-12-27T09:00:00.000Z", details: { subsystem: "platform", sequence: index },
  };
}
function verifier(): EmergencyStopAcknowledgementVerifier {
  return {
    async resolveAuthority(scope, authorityId, keyId) {
      if (scope !== "platform") return { ...AUTHORITY, scopes: [] };
      return { ...AUTHORITY, authorityId, keyId };
    },
    async verifyEd25519(input) {
      return verify(null, Buffer.from(input.canonicalPayload), publicKey, Buffer.from(input.signature));
    },
  };
}
function signedAcknowledgement(eventHash: string, overrides: Partial<EmergencyStopAcknowledgement> = {}): EmergencyStopAcknowledgement {
  const base = {
    acknowledgementId: "stop-ack-1", operationId: "stop-ack-operation-1",
    idempotencyKey: "stop-ack-idempotency-1", eventId: "stop-event-1", eventHash,
    authorityId: "owner-authority", keyId: "owner-key", algorithm: "Ed25519" as const,
    signedAt: "2026-12-27T09:01:00.000Z",
  };
  const payload = {
    format_version: 1, acknowledgement_id: base.acknowledgementId, operation_id: base.operationId,
    idempotency_key: base.idempotencyKey, event_id: base.eventId, event_hash: base.eventHash,
    authority_id: base.authorityId, key_id: base.keyId, algorithm: base.algorithm, signed_at: base.signedAt,
  };
  return {
    ...base, signature: sign(null, Buffer.from(canonical(payload)), privateKey).toString("base64url"),
    ...overrides,
  };
}
class MemoryStorage implements EmergencyStopOutboxStorage {
  bytes: Buffer | null = null;
  conflictOnce = false;
  readCanonicalEmergencyStopOutboxBytes() { return this.bytes ? Buffer.from(this.bytes) : null; }
  commitCanonicalEmergencyStopOutboxBytes(bytes: Buffer, expected: string | null) {
    if (this.conflictOnce) {
      this.conflictOnce = false;
      throw Object.assign(new Error("injected CAS conflict"), { code: "CONFLICT" });
    }
    const actual = this.bytes ? (awaitlessHash(this.bytes)) : null;
    if (actual !== expected) throw Object.assign(new Error("CAS conflict"), { code: "CONFLICT" });
    this.bytes = Buffer.from(bytes);
  }
}
function awaitlessHash(bytes: Buffer): string {
  return require("node:crypto").createHash("sha256").update(bytes).digest("hex") as string;
}

test("emergency-stop outbox durably enqueues canonical events and exact idempotent replays", async () => {
  const storage = new MemoryStorage();
  const outbox = new CanonicalEmergencyStopOutbox(storage, verifier());
  const first = await outbox.enqueue(command(1));
  const replay = await outbox.enqueue(command(1));
  assert.equal(first.outcome, "committed");
  assert.equal(replay.outcome, "replayed");
  assert.equal(first.event.event_hash, replay.event.event_hash);
  assert.equal((await outbox.listPending()).length, 1);
  await assert.rejects(outbox.enqueue({ ...command(1), reason: "changed request" }),
    (error: unknown) => error instanceof CanonicalEmergencyStopOutboxError && error.code === "CONFLICT");
});

test("emergency-stop acknowledgement is cryptographically verified and bound to exact event and authority", async () => {
  const storage = new MemoryStorage();
  const outbox = new CanonicalEmergencyStopOutbox(storage, verifier());
  const queued = await outbox.enqueue(command(1));
  const ack = signedAcknowledgement(queued.event.event_hash);
  const receipt = await outbox.acknowledge(ack);
  assert.equal(receipt.outcome, "committed");
  assert.equal(receipt.acknowledgement.event_hash, queued.event.event_hash);
  assert.equal((await outbox.listPending()).length, 0);
  assert.equal((await outbox.acknowledge(ack)).outcome, "replayed");
  assert.equal((await outbox.readSnapshot()).acknowledgements.length, 1);
});

test("emergency-stop outbox rejects forged signatures, wrong event hashes and unauthorized scopes", async () => {
  const storage = new MemoryStorage();
  const outbox = new CanonicalEmergencyStopOutbox(storage, verifier());
  const queued = await outbox.enqueue(command(1));
  const forged = signedAcknowledgement(queued.event.event_hash, { signature: Buffer.alloc(64, 3).toString("base64url") });
  await assert.rejects(outbox.acknowledge(forged), /signature_invalid/);
  const wrongEvent = signedAcknowledgement("f".repeat(64), { eventId: "stop-event-1" });
  await assert.rejects(outbox.acknowledge(wrongEvent), /event_binding_mismatch/);
  const unauthorized = new CanonicalEmergencyStopOutbox(storage, {
    ...verifier(),
    async resolveAuthority() { return { ...AUTHORITY, scopes: ["service:other"] }; },
  });
  await assert.rejects(unauthorized.acknowledge(signedAcknowledgement(queued.event.event_hash)), /not_authorized/);
  assert.equal((await outbox.listPending()).length, 1);
});

test("emergency-stop outbox retries CAS and applies bounded pending backpressure", async () => {
  const storage = new MemoryStorage();
  storage.conflictOnce = true;
  const outbox = new CanonicalEmergencyStopOutbox(storage, verifier());
  assert.equal((await outbox.enqueue(command(1))).outcome, "committed");
  for (let index = 2; index <= 128; index += 1) await outbox.enqueue(command(index));
  await assert.rejects(outbox.enqueue(command(129)), /pending_backpressure/);
  assert.equal((await outbox.listPending(128)).length, 128);
});

test("RecursiveEarthStore emergency-stop outbox survives close and reopen on the shared native coordinator", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-emergency-stop-"));
  const options = {
    dataFile: path.join(root, "recursive-earth-state.json"),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  let store = new RecursiveEarthStore(options);
  try {
    const outbox = new CanonicalEmergencyStopOutbox(store, verifier());
    const committed = await outbox.enqueue(command(1));
    store.close();
    store = new RecursiveEarthStore(options);
    const reopened = new CanonicalEmergencyStopOutbox(store, verifier());
    const snapshot = await reopened.readSnapshot();
    assert.equal(snapshot.events[0].event_hash, committed.event.event_hash);
    assert.equal(snapshot.events.length, 1);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fresh process recovers an emergency-stop enqueue interrupted after durable transaction intent", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-emergency-stop-crash-"));
  const fixture = path.join(process.cwd(), "tests/fixtures/canonicalEmergencyStopOutboxCrashChild.ts");
  const crashed = spawnSync("bun", ["run", fixture], {
    encoding: "utf8", timeout: 20_000,
    env: { ...process.env, RE_EMERGENCY_STOP_CRASH_ROOT: root },
  });
  assert.equal(crashed.status, 86, crashed.stderr);
  assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), true);
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, "recursive-earth-state.json"), backupRoot: root,
    nativePersistenceFactory: paths => createNativeStoreTestDependencies(paths),
  });
  try {
    const snapshot = await new CanonicalEmergencyStopOutbox(store, verifier()).readSnapshot();
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].event_id, "stop-crash-event");
    assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), false);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
