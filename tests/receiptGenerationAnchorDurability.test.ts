import assert from "node:assert/strict";
import test from "node:test";

/**
 * Test-only model of an independently protected monotonic anchor authority.
 *
 * The authority's durable generation is not an archive-side file. Its
 * compare-and-advance operation models a service/HSM/database primitive that
 * enforces monotonic updates outside the archive writer's control. These
 * tests do not prove that a real provider has this property.
 */
type Anchor = { generation: number; digest: string };
type Fault = "beforeCommit" | "afterCommitBeforeAck";

const isDigest = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

class MonotonicAnchorAuthority {
  private durable: Anchor | null;
  private corrupt = false;

  constructor(initial: Anchor, private fault?: (point: Fault) => void) {
    this.durable = { ...initial };
  }

  read(): Anchor {
    if (this.corrupt || !this.durable) throw new Error("trusted_anchor_unavailable");
    return { ...this.durable };
  }

  corruptForTest() { this.corrupt = true; }

  compareAndAdvance(expectedGeneration: number, next: Anchor): "advanced" | "already_advanced" {
    if (this.corrupt || !this.durable) throw new Error("trusted_anchor_unavailable");
    if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 ||
        !Number.isSafeInteger(next.generation) || next.generation !== expectedGeneration + 1 ||
        !isDigest(next.digest)) throw new Error("anchor_update_invalid");

    if (this.durable.generation === next.generation && this.durable.digest === next.digest) {
      return "already_advanced";
    }
    if (this.durable.generation !== expectedGeneration) throw new Error("anchor_compare_failed");

    this.fault?.("beforeCommit");
    this.durable = { ...next };
    this.fault?.("afterCommitBeforeAck");
    return "advanced";
  }
}

type ArchiveCandidate = { generation: number; digest: string };
function assertArchiveAccepted(candidate: ArchiveCandidate, trusted: Anchor): void {
  if (!Number.isSafeInteger(candidate.generation) || candidate.generation < 0 || !isDigest(candidate.digest)) {
    throw new Error("archive_candidate_invalid");
  }
  if (candidate.generation < trusted.generation) throw new Error("archive_rollback_detected");
  if (candidate.generation > trusted.generation) throw new Error("archive_ahead_of_trust_anchor");
  if (candidate.digest !== trusted.digest) throw new Error("archive_digest_mismatch");
}

const d = (name: string) => requireDigest(name);
function requireDigest(name: string): string {
  // Stable deterministic fixture digest; not used as a cryptographic primitive.
  const alphabet = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 64; i++) out += alphabet[(name.charCodeAt(i % name.length) + i) % 16];
  return out;
}

test("RGA-D01: failure before the independent authority commits leaves its generation unchanged", () => {
  const authority = new MonotonicAnchorAuthority(
    { generation: 7, digest: d("seven") },
    point => { if (point === "beforeCommit") throw new Error("injected_before_anchor_commit"); }
  );
  assert.throws(
    () => authority.compareAndAdvance(7, { generation: 8, digest: d("eight") }),
    /injected_before_anchor_commit/
  );
  assert.deepEqual(authority.read(), { generation: 7, digest: d("seven") });
});

test("RGA-D02: lost acknowledgement after commit is safely resolved by reading and retrying", () => {
  const authority = new MonotonicAnchorAuthority(
    { generation: 2, digest: d("two") },
    point => { if (point === "afterCommitBeforeAck") throw new Error("injected_ack_loss"); }
  );
  const next = { generation: 3, digest: d("three") };
  assert.throws(() => authority.compareAndAdvance(2, next), /injected_ack_loss/);
  assert.deepEqual(authority.read(), next);
  assert.equal(authority.compareAndAdvance(2, next), "already_advanced");
  assert.deepEqual(authority.read(), next);
});

test("RGA-D03: stale concurrent writers cannot overwrite a newer trusted generation", () => {
  const authority = new MonotonicAnchorAuthority({ generation: 10, digest: d("ten") });
  authority.compareAndAdvance(10, { generation: 11, digest: d("eleven") });
  assert.throws(
    () => authority.compareAndAdvance(10, { generation: 11, digest: d("attacker") }),
    /anchor_compare_failed/
  );
  assert.deepEqual(authority.read(), { generation: 11, digest: d("eleven") });
});

test("RGA-D04: archive published before anchor advancement remains untrusted after anchor failure", () => {
  const authority = new MonotonicAnchorAuthority({ generation: 4, digest: d("four") });
  const publishedArchive = { generation: 5, digest: d("five") };
  assert.throws(
    () => assertArchiveAccepted(publishedArchive, authority.read()),
    /archive_ahead_of_trust_anchor/
  );
  assert.deepEqual(authority.read(), { generation: 4, digest: d("four") });
  assert.doesNotThrow(() => assertArchiveAccepted({ generation: 4, digest: d("four") }, authority.read()));
});

test("RGA-D05: replaying an old exported anchor cannot roll back independent authority state", () => {
  const authority = new MonotonicAnchorAuthority({ generation: 20, digest: d("twenty") });
  const oldExport = { generation: 19, digest: d("nineteen") };
  authority.compareAndAdvance(20, { generation: 21, digest: d("twenty-one") });
  assert.deepEqual(oldExport, { generation: 19, digest: d("nineteen") });
  assert.deepEqual(authority.read(), { generation: 21, digest: d("twenty-one") });
  assert.throws(() => authority.compareAndAdvance(19, { generation: 20, digest: d("replayed-twenty") }), /anchor_compare_failed/);
});

test("RGA-D06: unavailable or corrupted trust authority fails closed", () => {
  const authority = new MonotonicAnchorAuthority({ generation: 1, digest: d("one") });
  authority.corruptForTest();
  assert.throws(() => authority.read(), /trusted_anchor_unavailable/);
  assert.throws(
    () => authority.compareAndAdvance(1, { generation: 2, digest: d("two") }),
    /trusted_anchor_unavailable/
  );
});
