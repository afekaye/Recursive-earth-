import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import test from "node:test";

/**
 * Test-only anti-rollback policy model.
 *
 * The signing key is supplied by the test harness and is deliberately NOT
 * stored beside the archive or anchor. The anchor object represents a
 * separately protected monotonic trust service; this file does not implement
 * production key custody, hardware monotonic counters, or remote consensus.
 */
type ArchiveSnapshot = { generation: number; digest: string };
type AnchorPayload = { version: 1; generation: number; archiveDigest: string };
type SignedAnchor = { payload: AnchorPayload; mac: string };

const validDigest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function canonicalPayload(payload: AnchorPayload): string {
  return JSON.stringify({
    version: payload.version,
    generation: payload.generation,
    archiveDigest: payload.archiveDigest
  });
}

function signAnchor(snapshot: ArchiveSnapshot, key: Buffer): SignedAnchor {
  if (!Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0 || !validDigest(snapshot.digest)) {
    throw new Error("archive_snapshot_invalid");
  }
  const payload: AnchorPayload = {
    version: 1,
    generation: snapshot.generation,
    archiveDigest: snapshot.digest
  };
  const mac = createHmac("sha256", key).update(canonicalPayload(payload), "utf8").digest("hex");
  return { payload, mac };
}

function verifyAnchor(anchor: SignedAnchor | null | undefined, key: Buffer): AnchorPayload {
  if (!anchor) throw new Error("generation_anchor_missing");
  const p = (anchor as SignedAnchor).payload;
  if (!p || p.version !== 1 || !Number.isSafeInteger(p.generation) || p.generation < 0 ||
      !validDigest(p.archiveDigest) || !validDigest((anchor as SignedAnchor).mac)) {
    throw new Error("generation_anchor_invalid");
  }
  const expected = Buffer.from(
    createHmac("sha256", key).update(canonicalPayload(p), "utf8").digest("hex"),
    "hex"
  );
  const supplied = Buffer.from(anchor.mac, "hex");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    throw new Error("generation_anchor_authentication_failed");
  }
  return p;
}

function assertSnapshotAnchored(
  snapshot: ArchiveSnapshot,
  anchor: SignedAnchor | null | undefined,
  key: Buffer
): void {
  const trusted = verifyAnchor(anchor, key);
  if (!Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0 || !validDigest(snapshot.digest)) {
    throw new Error("archive_snapshot_invalid");
  }
  if (snapshot.generation < trusted.generation) throw new Error("archive_generation_rollback");
  if (snapshot.generation > trusted.generation) throw new Error("archive_generation_unanchored");
  if (snapshot.digest !== trusted.archiveDigest) throw new Error("archive_digest_not_anchored");
}

function advanceAnchor(
  current: SignedAnchor | null | undefined,
  next: ArchiveSnapshot,
  key: Buffer
): SignedAnchor {
  const trusted = verifyAnchor(current, key);
  if (!Number.isSafeInteger(next.generation) || next.generation !== trusted.generation + 1 ||
      !validDigest(next.digest)) {
    throw new Error("generation_anchor_step_invalid");
  }
  return signAnchor(next, key);
}

const keyA = Buffer.from("test-only-key-material-not-for-production-0001");
const digest = (label: string) => createHmac("sha256", "fixture-digest").update(label).digest("hex");

test("RGA-01: only the exact anchored generation and archive digest are accepted", () => {
  const snapshot = { generation: 12, digest: digest("generation-12") };
  const anchor = signAnchor(snapshot, keyA);
  assert.doesNotThrow(() => assertSnapshotAnchored(snapshot, anchor, keyA));
  assert.throws(
    () => assertSnapshotAnchored({ generation: 11, digest: digest("generation-11") }, anchor, keyA),
    /archive_generation_rollback/
  );
  assert.throws(
    () => assertSnapshotAnchored({ generation: 12, digest: digest("tampered-same-generation") }, anchor, keyA),
    /archive_digest_not_anchored/
  );
  assert.throws(
    () => assertSnapshotAnchored({ generation: 13, digest: digest("future-uncommitted") }, anchor, keyA),
    /archive_generation_unanchored/
  );
});

test("RGA-02: modified anchors and wrong keys fail authentication", () => {
  const anchor = signAnchor({ generation: 4, digest: digest("four") }, keyA);
  const changed: SignedAnchor = {
    payload: { ...anchor.payload, generation: 3 },
    mac: anchor.mac
  };
  assert.throws(() => verifyAnchor(changed, keyA), /generation_anchor_authentication_failed/);
  assert.throws(
    () => assertSnapshotAnchored({ generation: 4, digest: digest("four") }, anchor, Buffer.from("different-key")),
    /generation_anchor_authentication_failed/
  );
});

test("RGA-03: missing and malformed anchors fail closed", () => {
  assert.throws(() => verifyAnchor(undefined, keyA), /generation_anchor_missing/);
  assert.throws(
    () => verifyAnchor({ payload: { version: 1, generation: -1, archiveDigest: "bad" }, mac: "bad" }, keyA),
    /generation_anchor_invalid/
  );
});

test("RGA-04: anchor advancement is strictly monotonic and one generation at a time", () => {
  const first = signAnchor({ generation: 0, digest: digest("zero") }, keyA);
  assert.throws(
    () => advanceAnchor(first, { generation: 2, digest: digest("two") }, keyA),
    /generation_anchor_step_invalid/
  );
  assert.throws(
    () => advanceAnchor(first, { generation: 0, digest: digest("replacement") }, keyA),
    /generation_anchor_step_invalid/
  );
  const second = advanceAnchor(first, { generation: 1, digest: digest("one") }, keyA);
  assert.doesNotThrow(() => assertSnapshotAnchored({ generation: 1, digest: digest("one") }, second, keyA));
  assert.throws(
    () => assertSnapshotAnchored({ generation: 0, digest: digest("zero") }, second, keyA),
    /archive_generation_rollback/
  );
  assert.throws(
    () => assertSnapshotAnchored({ generation: 1, digest: digest("one") }, first, keyA),
    /archive_generation_unanchored/
  );
});
