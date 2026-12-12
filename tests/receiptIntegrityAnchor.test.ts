import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  initializeExternalAnchor,
  sealNextManifest,
  verifyAndAdvanceAnchor
} from "./helpers/receiptIntegrityAnchor.mjs";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-receipt-anchor-"));
  const archiveDir = path.join(root, "archive");
  const trustDir = path.join(root, "external-trust");
  const genesisDigest = digest("genesis-manifest");
  await initializeExternalAnchor(trustDir, randomBytes(32), genesisDigest);
  return { root, archiveDir, trustDir, genesisDigest };
}
const payload = (generation: number, marker: string) => ({ generation, entries: [marker] });

test("external monotonic anchor accepts a signed next generation and survives verifier restart", async () => {
  const f = await fixture();
  try {
    const next = await sealNextManifest(payload(1, "receipt-a"), f.trustDir);
    assert.deepEqual(await verifyAndAdvanceAnchor(next, f.trustDir), {
      status: "anchor_advanced", generation: 1
    });
    assert.deepEqual(await verifyAndAdvanceAnchor(next, f.trustDir), {
      status: "already_anchored", generation: 1
    });
    const persisted = JSON.parse(await readFile(path.join(f.trustDir, "monotonic-state.json"), "utf8"));
    assert.equal(persisted.generation, 1);
    assert.notEqual(f.archiveDir, f.trustDir);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("manifest authentication is stable across object key ordering", async () => {
  const f = await fixture();
  try {
    const left = await sealNextManifest({
      generation: 1,
      entries: [{ transactionId: "tx-1", metadata: { z: 9, a: 1 } }]
    }, f.trustDir);
    const right = await sealNextManifest({
      entries: [{ metadata: { a: 1, z: 9 }, transactionId: "tx-1" }],
      generation: 1
    }, f.trustDir);
    assert.deepEqual(left.integrity, right.integrity);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("canonical hashing preserves own properties named __proto__", async () => {
  const f = await fixture();
  try {
    const firstPayload = JSON.parse('{"generation":1,"__proto__":"first"}');
    const secondPayload = JSON.parse('{"generation":1,"__proto__":"second"}');
    const first = await sealNextManifest(firstPayload, f.trustDir);
    const second = await sealNextManifest(secondPayload, f.trustDir);
    assert.notEqual(first.integrity.manifestDigest, second.integrity.manifestDigest);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("non-JSON values cannot be sealed into an authenticated manifest", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      sealNextManifest({ generation: 1, invalid: Number.NaN }, f.trustDir),
      /manifest_payload_not_canonical_json/
    );
    await assert.rejects(
      sealNextManifest({ generation: 1, invalid: undefined }, f.trustDir),
      /manifest_payload_not_canonical_json/
    );
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("restoring an older correctly signed archive generation is rejected", async () => {
  const f = await fixture();
  try {
    const generation1 = await sealNextManifest(payload(1, "a"), f.trustDir);
    await verifyAndAdvanceAnchor(generation1, f.trustDir);
    const generation2 = await sealNextManifest(payload(2, "b"), f.trustDir);
    await verifyAndAdvanceAnchor(generation2, f.trustDir);
    await assert.rejects(
      verifyAndAdvanceAnchor(generation1, f.trustDir),
      /manifest_generation_rollback_detected/
    );
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("equal-generation payload tampering fails HMAC authentication", async () => {
  const f = await fixture();
  try {
    const signed = await sealNextManifest(payload(1, "original"), f.trustDir);
    const tampered = { ...signed, payload: payload(1, "modified") };
    await assert.rejects(
      verifyAndAdvanceAnchor(tampered, f.trustDir),
      /manifest_authentication_failed/
    );
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("recovery advances the external anchor after a crash between manifest and anchor publication", async () => {
  const f = await fixture();
  try {
    const committedManifest = await sealNextManifest(payload(1, "durable-before-anchor"), f.trustDir);
    // Simulate durable archive-manifest publication, then a crash before the
    // independent monotonic witness advances from generation zero.
    await mkdir(f.archiveDir, { recursive: true });
    const manifestPath = path.join(f.archiveDir, "manifest.json");
    await writeFile(manifestPath, JSON.stringify(committedManifest), { flag: "wx" });
    const recoveredManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.deepEqual(await verifyAndAdvanceAnchor(recoveredManifest, f.trustDir), {
      status: "anchor_advanced", generation: 1
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("generation gaps and broken previous-digest links fail closed", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      sealNextManifest(payload(2, "skipped"), f.trustDir),
      /manifest_generation_not_next/
    );
    const valid = await sealNextManifest(payload(1, "one"), f.trustDir);
    const broken = {
      ...valid,
      integrity: { ...valid.integrity, previousDigest: digest("wrong predecessor") }
    };
    // A changed chain link is also covered by the HMAC, so it cannot be edited.
    await assert.rejects(verifyAndAdvanceAnchor(broken, f.trustDir), /manifest_authentication_failed/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("missing external trust state is never treated as an empty archive", async () => {
  const f = await fixture();
  try {
    await rm(f.trustDir, { recursive: true, force: true });
    await mkdir(f.trustDir, { recursive: true });
    await assert.rejects(
      verifyAndAdvanceAnchor({ payload: payload(1, "x"), integrity: {} }, f.trustDir),
      /external_trust_anchor_missing_or_unreadable/
    );
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("concurrent competing manifests cannot fork the monotonic anchor at one generation", async () => {
  const f = await fixture();
  try {
    const [first, competing] = await Promise.all([
      sealNextManifest(payload(1, "first-writer"), f.trustDir),
      sealNextManifest(payload(1, "competing-writer"), f.trustDir)
    ]);
    const results = await Promise.allSettled([
      verifyAndAdvanceAnchor(first, f.trustDir),
      verifyAndAdvanceAnchor(competing, f.trustDir)
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected");
    assert.match(String(rejected?.status === "rejected" ? rejected.reason : ""), /manifest_same_generation_fork_detected/);
    const persisted = JSON.parse(await readFile(path.join(f.trustDir, "monotonic-state.json"), "utf8"));
    assert.equal(persisted.generation, 1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("co-rollback of the file-backed trust state is outside this model's protection", async () => {
  const f = await fixture();
  try {
    const anchorPath = path.join(f.trustDir, "monotonic-state.json");
    const rolledBackTrustState = await readFile(anchorPath, "utf8");
    const generation1 = await sealNextManifest(payload(1, "one"), f.trustDir);
    await verifyAndAdvanceAnchor(generation1, f.trustDir);
    const generation2 = await sealNextManifest(payload(2, "two"), f.trustDir);
    await verifyAndAdvanceAnchor(generation2, f.trustDir);

    // Explicitly model an attacker who can roll back BOTH the archive and the
    // supposedly external file-backed witness. The old signed generation is
    // then accepted, proving why production needs a non-rollbackable witness.
    await writeFile(anchorPath, rolledBackTrustState);
    assert.deepEqual(await verifyAndAdvanceAnchor(generation1, f.trustDir), {
      status: "anchor_advanced", generation: 1
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("archive-local integrity data cannot replace the independent trust directory", async () => {
  const f = await fixture();
  try {
    const next = await sealNextManifest(payload(1, "a"), f.trustDir);
    const archiveCopy = path.join(f.archiveDir, "copied-trust");
    await import("node:fs/promises").then(fs => fs.mkdir(f.archiveDir, { recursive: true }));
    await import("node:fs/promises").then(fs => fs.copyFile(path.join(f.trustDir, "monotonic-state.json"), archiveCopy));
    assert.equal(await readFile(archiveCopy, "utf8"), await readFile(path.join(f.trustDir, "monotonic-state.json"), "utf8"));
    await verifyAndAdvanceAnchor(next, f.trustDir);
    // The archive copy is intentionally stale and is never consulted by verifier.
    assert.notEqual(await readFile(archiveCopy, "utf8"), await readFile(path.join(f.trustDir, "monotonic-state.json"), "utf8"));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
