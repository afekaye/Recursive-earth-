import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  CanonicalLeaseHistory,
  CanonicalLeaseHistoryError,
  EMPTY_CANONICAL_LEASE_HEAD,
  type LeaseCertificateVerifier,
  type LeaseGrantCertificate,
  type CanonicalLeaseHistoryStorage,
  type LeaseMembership,
} from "../server/innovationEngine/canonicalLeaseHistory.ts";
import { RecursiveEarthStore } from "../server/store.ts";
import { createNativeStoreTestDependencies } from "./helpers/nativeStoreTestDependencies.ts";

const PRIVATE_KEYS = [7, 8, 9].map(seed => createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, seed)]),
  format: "der",
  type: "pkcs8",
}));
const PUBLIC_KEYS = PRIVATE_KEYS.map(key => createPublicKey(key));
const VOTERS = [
  { peerId: "peer-a", keyId: "key-a" },
  { peerId: "peer-b", keyId: "key-b" },
  { peerId: "peer-c", keyId: "key-c" },
];
const MEMBERSHIP_DIGEST = createHash("sha256")
  .update(JSON.stringify({ clusterId: "cluster-main", membershipEpoch: 4, voters: VOTERS }))
  .digest("hex");

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function makeCertificate(epoch: number, leaseId = `lease-${epoch}`): LeaseGrantCertificate {
  const payload = {
    format_version: 1 as const,
    cluster_id: "cluster-main",
    lease_id: leaseId,
    epoch,
    holder_id: "agent-primary",
    issued_at: `2026-12-27T09:00:${String(epoch).padStart(2, "0")}.000Z`,
    expires_at: `2026-12-27T10:00:${String(epoch).padStart(2, "0")}.000Z`,
    membership_epoch: 4,
    membership_digest: MEMBERSHIP_DIGEST,
  };
  const bytes = Buffer.from(canonical(payload));
  const acknowledgements = VOTERS.slice(0, 2).map((voter, index) => ({
    peer_id: voter.peerId,
    key_id: voter.keyId,
    algorithm: "Ed25519" as const,
    signature: sign(null, bytes, PRIVATE_KEYS[index]).toString("base64url"),
  }));
  return { ...payload, acknowledgements };
}

const verifier: LeaseCertificateVerifier = {
  async resolveMembership(clusterId, membershipEpoch): Promise<LeaseMembership> {
    return {
      clusterId,
      membershipEpoch,
      membershipDigest: MEMBERSHIP_DIGEST,
      voters: VOTERS,
      quorum: 2,
    };
  },
  async verifyEd25519(input) {
    const index = VOTERS.findIndex(voter => voter.peerId === input.peerId && voter.keyId === input.keyId);
    if (index < 0) return false;
    return verify(null, Buffer.from(input.canonicalPayload), PUBLIC_KEYS[index], Buffer.from(input.signature));
  },
};

class MemoryStorage implements CanonicalLeaseHistoryStorage {
  bytes: Buffer | null = null;
  conflictOnce = false;
  readCanonicalLeaseHistoryBytes(): Buffer | null { return this.bytes ? Buffer.from(this.bytes) : null; }
  commitCanonicalLeaseHistoryBytes(bytes: Buffer, expected: string | null): void {
    if (this.conflictOnce) {
      this.conflictOnce = false;
      throw Object.assign(new Error("injected CAS conflict"), { code: "CONFLICT" });
    }
    if (expected === null ? this.bytes !== null :
      !this.bytes || createHash("sha256").update(this.bytes).digest("hex") !== expected) {
      throw Object.assign(new Error("CAS conflict"), { code: "CONFLICT" });
    }
    this.bytes = Buffer.from(bytes);
  }
}

function command(epoch: number) {
  return {
    operationId: `operation-${epoch}`,
    idempotencyKey: `idempotency-${epoch}`,
    actor: "agent-1",
    certificate: makeCertificate(epoch),
  };
}

test("lease history verifies real Ed25519 quorum signatures and exact idempotent replay", async () => {
  const history = new CanonicalLeaseHistory(new MemoryStorage(), verifier);
  const first = await history.appendGrantDurably(command(1));
  const replay = await history.appendGrantDurably(command(1));
  assert.equal(first.outcome, "committed");
  assert.equal(replay.outcome, "replayed");
  assert.equal(replay.grant?.grant_hash, first.grant?.grant_hash);
  const snapshot = await history.readVerifiedHistory();
  assert.equal(snapshot.grants.length, 1);
  assert.equal(snapshot.grants[0].sequence, 1);
  assert.equal(snapshot.head_hash, first.headHash);
});

test("lease history rejects invalid signatures, non-voter identities and duplicate acknowledgements", async () => {
  const storage = new MemoryStorage();
  const history = new CanonicalLeaseHistory(storage, verifier);
  const invalid = command(1);
  invalid.certificate.acknowledgements[0].signature = Buffer.alloc(64, 9).toString("base64url");
  await assert.rejects(history.appendGrantDurably(invalid), error =>
    error instanceof CanonicalLeaseHistoryError && error.code === "CERTIFICATE");

  const duplicate = command(1);
  duplicate.certificate.acknowledgements[1].peer_id = duplicate.certificate.acknowledgements[0].peer_id;
  duplicate.certificate.acknowledgements[1].key_id = duplicate.certificate.acknowledgements[0].key_id;
  await assert.rejects(history.appendGrantDurably(duplicate), /duplicate/);

  const outsider = command(1);
  outsider.certificate.acknowledgements[0].peer_id = "peer-0";
  await assert.rejects(history.appendGrantDurably(outsider), /not_from_current_voter/);
});

test("lease history enforces monotonic epochs and unique lease/quorum identities", async () => {
  const history = new CanonicalLeaseHistory(new MemoryStorage(), verifier);
  await history.appendGrantDurably(command(2));
  await assert.rejects(history.appendGrantDurably(command(1)), /epoch_or_lease_identity_conflict/);
  const repeatedLease = { ...command(3), certificate: makeCertificate(3, "lease-2") };
  await assert.rejects(history.appendGrantDurably(repeatedLease), /epoch_or_lease_identity_conflict/);
});

test("lease history retries CAS races and rejects idempotency reuse with changed content", async () => {
  const storage = new MemoryStorage();
  storage.conflictOnce = true;
  const history = new CanonicalLeaseHistory(storage, verifier);
  const result = await history.appendGrantDurably(command(1));
  assert.equal(result.outcome, "committed");
  const altered = command(1);
  altered.actor = "different-actor";
  await assert.rejects(history.appendGrantDurably(altered), /idempotency_conflict/);
});

test("concurrent lease appends serialize by CAS and never commit a non-monotonic epoch", async () => {
  const storage = new MemoryStorage();
  const history = new CanonicalLeaseHistory(storage, verifier);
  await history.appendGrantDurably(command(1));
  const results = await Promise.allSettled([
    history.appendGrantDurably(command(2)),
    history.appendGrantDurably(command(3)),
  ]);
  assert.ok(results.filter(result => result.status === "fulfilled").length >= 1);
  assert.ok(results.filter(result => result.status === "rejected").length <= 1);
  const snapshot = await history.readVerifiedHistory();
  assert.ok(snapshot.grants.length === 2 || snapshot.grants.length === 3);
  assert.equal(snapshot.grants[0].certificate.epoch, 1);
  for (let index = 1; index < snapshot.grants.length; index += 1) {
    assert.ok(snapshot.grants[index].certificate.epoch > snapshot.grants[index - 1].certificate.epoch);
  }
});

test("lease history restore verifies signatures, requires exact head and preserves committed prefix", async () => {
  const history = new CanonicalLeaseHistory(new MemoryStorage(), verifier);
  await history.appendGrantDurably(command(1));
  const prefix = await history.readVerifiedHistory();
  await history.appendGrantDurably(command(2));
  const current = await history.readVerifiedHistory();
  await assert.rejects(history.restoreVerifiedHistory(prefix, current.head_hash), /would_truncate_history/);
  await assert.rejects(history.restoreVerifiedHistory(current, prefix.head_hash), /head_conflict/);
  const restored = await history.restoreVerifiedHistory(current, current.head_hash);
  assert.equal(restored.headHash, current.head_hash);
  assert.equal((await history.readVerifiedHistory()).grants.length, 2);
});

test("lease history rejects tampered chain, malformed schema and oversized stored bytes", async () => {
  const storage = new MemoryStorage();
  const history = new CanonicalLeaseHistory(storage, verifier);
  await history.appendGrantDurably(command(1));
  const parsed = JSON.parse(storage.bytes!.toString("utf8"));
  parsed.grants[0].certificate.holder_id = "tampered";
  storage.bytes = Buffer.from(JSON.stringify(parsed));
  await assert.rejects(history.readVerifiedHistory(), /digest_mismatch|hash_mismatch|not_canonical/);
  storage.bytes = Buffer.alloc(8 * 1024 * 1024 + 1);
  await assert.rejects(history.readVerifiedHistory(), /size_limit/);
  assert.equal(EMPTY_CANONICAL_LEASE_HEAD.length, 64);
});

test("RecursiveEarthStore lease history shares durable store root across close and reopen", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-lease-history-"));
  const options = {
    dataFile: path.join(root, "recursive-earth-state.json"),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  let store = new RecursiveEarthStore(options);
  try {
    const history = new CanonicalLeaseHistory(store, verifier);
    const receipt = await history.appendGrantDurably(command(1));
    store.close();
    store = new RecursiveEarthStore(options);
    const reopened = new CanonicalLeaseHistory(store, verifier);
    const snapshot = await reopened.readVerifiedHistory();
    assert.equal(snapshot.grants[0].grant_hash, receipt.grant?.grant_hash);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fresh process recovers a lease-history append interrupted after durable transaction intent", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "re-lease-history-crash-"));
  const fixture = path.join(process.cwd(), "tests/fixtures/canonicalLeaseHistoryCrashChild.ts");
  const crashed = spawnSync("bun", ["run", fixture], {
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, RE_LEASE_HISTORY_CRASH_ROOT: root },
  });
  assert.equal(crashed.status, 86, crashed.stderr);
  assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), true);
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, "recursive-earth-state.json"),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  });
  try {
    const snapshot = new CanonicalLeaseHistory(store, verifier);
    // The child used the same deterministic Ed25519 seed and membership.
    const result = await snapshot.readVerifiedHistory();
    assert.equal(result.grants.length, 1);
    assert.equal(result.grants[0].certificate.epoch, 1);
    assert.equal(fs.existsSync(path.join(root, "re-store-transaction.json")), false);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
