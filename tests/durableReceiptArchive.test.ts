import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Isolated filesystem protocol model. Deliberately not imported by production.
 * The manifest is the sole commit authority; unreferenced segments are orphans.
 */
type Receipt = {
  txId: string;
  actorId: string;
  fingerprint: string;
  endpoint: string;
  method: string;
  baseRevision: number;
  committedAt: string;
  outcome: string;
};
type SegmentRef = { file: string; sha256: string };
type Manifest = { version: 1; generation: number; segments: SegmentRef[] };
type FaultPoint = "afterSegmentPartialWrite" | "beforeSegmentFlush" | "beforeSegmentRename" | "afterSegmentRename" | "afterManifestPartialWrite" | "beforeManifestFlush" | "beforeManifestRename" | "afterManifestRename";
type ArchiveOptions = { cacheEntries?: number; cacheBytes?: number; fault?: (point: FaultPoint) => void };

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const canonical = (r: Receipt) => JSON.stringify(r);
const identity = (r: Receipt) => digest(JSON.stringify([
  r.actorId, r.fingerprint, r.endpoint, r.method, r.baseRevision
]));

class ReceiptConflict extends Error {
  constructor() { super("conflict_review"); }
}
class ArchiveIntegrityError extends Error {}

class SyntheticReceiptArchive {
  private cache = new Map<string, { receipt: Receipt; bytes: number }>();
  private cacheSize = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(private readonly dir: string, private readonly options: ArchiveOptions = {}) {
    this.maxEntries = options.cacheEntries ?? 64;
    this.maxBytes = options.cacheBytes ?? 64 * 1024;
  }

  private async serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private manifestPath() { return path.join(this.dir, "manifest.json"); }

  private async readBoundedRegularFile(file: string, maxBytes: number, missingCode: string, oversizedCode: string): Promise<Buffer> {
    let handle;
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile()) throw new ArchiveIntegrityError("archive_entry_not_regular_file");
      if (stat.size > maxBytes) throw new ArchiveIntegrityError(oversizedCode);
      return await handle.readFile();
    } catch (error) {
      if (error instanceof ArchiveIntegrityError) throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ELOOP") throw new ArchiveIntegrityError("archive_symlink_rejected");
      if (code === "ENOENT") throw new ArchiveIntegrityError(missingCode);
      throw new ArchiveIntegrityError("archive_file_unreadable");
    } finally {
      await handle?.close();
    }
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  private isReceipt(value: unknown): value is Receipt {
    if (!this.isRecord(value)) return false;
    const keys = ["txId", "actorId", "fingerprint", "endpoint", "method", "baseRevision", "committedAt", "outcome"];
    if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) return false;
    for (const key of ["txId", "actorId", "fingerprint", "endpoint", "method", "committedAt", "outcome"]) {
      if (typeof value[key] !== "string" || !(value[key] as string).trim()) return false;
    }
    return Number.isSafeInteger(value.baseRevision) && (value.baseRevision as number) >= 0 &&
      Number.isFinite(Date.parse(value.committedAt as string));
  }

  private async loadManifest(): Promise<Manifest> {
    const bytes = await this.readBoundedRegularFile(this.manifestPath(), 1024 * 1024,
      "manifest_missing_or_unreadable", "manifest_oversized");
    let manifest: unknown;
    try { manifest = JSON.parse(bytes.toString("utf8")); }
    catch { throw new ArchiveIntegrityError("manifest_invalid_json"); }
    if (!this.isRecord(manifest) || manifest.version !== 1 ||
        !Number.isSafeInteger(manifest.generation) || (manifest.generation as number) < 0 ||
        !Array.isArray(manifest.segments)) {
      throw new ArchiveIntegrityError("manifest_invalid_shape");
    }
    const names = new Set<string>();
    for (const ref of manifest.segments) {
      if (!this.isRecord(ref) || Object.keys(ref).length !== 2 ||
          typeof ref.file !== "string" || typeof ref.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(ref.sha256) ||
          path.basename(ref.file) !== ref.file || !/^((segment|compact)-[a-zA-Z0-9._-]+)\.json$/.test(ref.file) ||
          names.has(ref.file)) {
        throw new ArchiveIntegrityError("manifest_invalid_segment_reference");
      }
      names.add(ref.file);
    }
    return manifest as unknown as Manifest;
  }

  private async readSegment(ref: SegmentRef): Promise<Receipt[]> {
    const bytes = await this.readBoundedRegularFile(path.join(this.dir, ref.file), 8 * 1024 * 1024,
      "referenced_segment_missing", "segment_oversized");
    if (digest(bytes) !== ref.sha256) throw new ArchiveIntegrityError("segment_digest_mismatch");
    let rows: unknown;
    try { rows = JSON.parse(bytes.toString("utf8")); }
    catch { throw new ArchiveIntegrityError("segment_invalid_json"); }
    if (!Array.isArray(rows) || rows.length > 10000 || !rows.every(row => this.isReceipt(row))) {
      throw new ArchiveIntegrityError("segment_invalid_receipt_rows");
    }
    return rows as Receipt[];
  }

  async verify(): Promise<Manifest> {
    const manifest = await this.loadManifest();
    const seen = new Map<string, string>();
    for (const ref of manifest.segments) {
      for (const row of await this.readSegment(ref)) {
        const prior = seen.get(row.txId);
        const id = identity(row);
        if (prior && prior !== id) throw new ArchiveIntegrityError("duplicate_id_identity_conflict");
        if (prior) throw new ArchiveIntegrityError("duplicate_id");
        seen.set(row.txId, id);
      }
    }
    return manifest;
  }

  private cachePut(receipt: Receipt) {
    const bytes = Buffer.byteLength(canonical(receipt));
    if (bytes > this.maxBytes || this.maxEntries <= 0) return;
    const old = this.cache.get(receipt.txId);
    if (old) { this.cacheSize -= old.bytes; this.cache.delete(receipt.txId); }
    this.cache.set(receipt.txId, { receipt, bytes });
    this.cacheSize += bytes;
    while (this.cache.size > this.maxEntries || this.cacheSize > this.maxBytes) {
      const first = this.cache.keys().next().value as string | undefined;
      if (!first) break;
      const entry = this.cache.get(first)!;
      this.cache.delete(first);
      this.cacheSize -= entry.bytes;
    }
  }

  cacheStats() { return { entries: this.cache.size, bytes: this.cacheSize }; }

  async lookup(txId: string, expected?: Receipt): Promise<Receipt | undefined> {
    // A hot-cache hit must never conceal missing, malformed, or modified durable history.
    await this.verify();
    const cached = this.cache.get(txId);
    if (cached) {
      this.cache.delete(txId);
      this.cache.set(txId, cached);
      if (expected && identity(cached.receipt) !== identity(expected)) throw new ReceiptConflict();
      return cached.receipt;
    }
    const manifest = await this.verify();
    for (const ref of manifest.segments) {
      const rows = await this.readSegment(ref);
      const found = rows.find(row => row.txId === txId);
      if (found) {
        if (expected && identity(found) !== identity(expected)) throw new ReceiptConflict();
        this.cachePut(found);
        return found;
      }
    }
    return undefined;
  }

  async append(receipt: Receipt): Promise<"committed" | "replayed"> {
    return this.serial(async () => {
      const prior = await this.lookup(receipt.txId);
      if (prior) {
        if (identity(prior) !== identity(receipt)) throw new ReceiptConflict();
        return "replayed";
      }
      const manifest = await this.verify();
      const segmentBytes = Buffer.from(JSON.stringify([receipt]));
      const file = `segment-${String(manifest.generation + 1).padStart(8, "0")}-${randomUUID()}.json`;
      const temp = path.join(this.dir, `.${file}.tmp`);
      const finalPath = path.join(this.dir, file);
      await this.writeAndFlush(temp, segmentBytes, "segment");
      this.options.fault?.("beforeSegmentRename");
      await rename(temp, finalPath);
      this.options.fault?.("afterSegmentRename");
      const next: Manifest = {
        version: 1,
        generation: manifest.generation + 1,
        segments: [...manifest.segments, { file, sha256: digest(segmentBytes) }]
      };
      await this.publishManifest(next);
      this.cachePut(receipt);
      return "committed";
    });
  }

  async compact(): Promise<void> {
    await this.serial(async () => {
      const manifest = await this.verify();
      const all: Receipt[] = [];
      for (const ref of manifest.segments) all.push(...await this.readSegment(ref));
      const bytes = Buffer.from(JSON.stringify(all));
      const file = `compact-${String(manifest.generation + 1).padStart(8, "0")}-${randomUUID()}.json`;
      const temp = path.join(this.dir, `.${file}.tmp`);
      await this.writeAndFlush(temp, bytes, "segment");
      this.options.fault?.("beforeSegmentRename");
      await rename(temp, path.join(this.dir, file));
      this.options.fault?.("afterSegmentRename");
      await this.publishManifest({
        version: 1,
        generation: manifest.generation + 1,
        segments: all.length ? [{ file, sha256: digest(bytes) }] : []
      });
      // Old files intentionally retained: garbage collection is a separate safe phase.
    });
  }

  private async writeAndFlush(file: string, bytes: Buffer, kind: "segment" | "manifest") {
    const handle = await open(file, "wx");
    try {
      if (kind === "segment" && this.options.fault) {
        await handle.write(bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))));
        this.options.fault("afterSegmentPartialWrite");
      } else if (kind === "manifest" && this.options.fault) {
        await handle.write(bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))));
        this.options.fault("afterManifestPartialWrite");
      }
      await handle.truncate(0);
      await handle.write(bytes, 0, bytes.length, 0);
      this.options.fault?.(kind === "segment" ? "beforeSegmentFlush" : "beforeManifestFlush");
      await handle.sync();
    } finally { await handle.close(); }
  }

  private async publishManifest(manifest: Manifest) {
    const bytes = Buffer.from(JSON.stringify(manifest));
    const temp = path.join(this.dir, `.manifest-${randomUUID()}.tmp`);
    await this.writeAndFlush(temp, bytes, "manifest");
    this.options.fault?.("beforeManifestRename");
    await rename(temp, this.manifestPath());
    this.options.fault?.("afterManifestRename");
    const reread = await readFile(this.manifestPath());
    if (!reread.equals(bytes)) throw new ArchiveIntegrityError("manifest_readback_mismatch");
    const parsed = JSON.parse(reread.toString("utf8")) as Manifest;
    if (parsed.generation !== manifest.generation) throw new ArchiveIntegrityError("manifest_generation_mismatch");
  }
}

const makeReceipt = (txId: string, patch: Partial<Receipt> = {}): Receipt => ({
  txId, actorId: "actor-1", fingerprint: "fp-1", endpoint: "/api/offline/sync",
  method: "POST", baseRevision: 7, committedAt: "2026-12-12T00:00:00.000Z",
  outcome: "revision-8", ...patch
});
async function fixture(options: ArchiveOptions = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-"));
  await mkdir(dir, { recursive: true });
  const archive = new SyntheticReceiptArchive(dir, options);
  // Empty archive is represented by an explicit, verified generation-zero manifest.
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ version: 1, generation: 0, segments: [] }));
  return { dir, archive, close: () => rm(dir, { recursive: true, force: true }) };
}

test("RAR-04: segment renamed before manifest is an orphan, not a committed receipt", async () => {
  const f = await fixture({ fault: point => { if (point === "afterSegmentRename") throw new Error("simulated_crash"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("orphan-1")), /simulated_crash/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("orphan-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
    assert.ok((await readdir(f.dir)).some(name => name.startsWith("segment-")));
  } finally { await f.close(); }
});

test("RAR-08: crash after manifest publication is recovered as an exact replay", async () => {
  const f = await fixture({ fault: point => { if (point === "afterManifestRename") throw new Error("lost_response"); } });
  try {
    const receipt = makeReceipt("ambiguous-1");
    await assert.rejects(f.archive.append(receipt), /lost_response/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
    assert.equal(await restarted.append(receipt), "replayed");
    assert.equal((await restarted.verify()).generation, 1);
  } finally { await f.close(); }
});

test("RAR-13: a modified segment fails closed", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("corrupt-1"));
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    await writeFile(path.join(f.dir, manifest.segments[0].file), "[]");
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_digest_mismatch/);
  } finally { await f.close(); }
});

test("RAR-15: a missing referenced segment is not an empty archive", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("missing-1"));
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    await rm(path.join(f.dir, manifest.segments[0].file));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /referenced_segment_missing/);
  } finally { await f.close(); }
});

test("RAR-17/18: compaction preserves replay identity and changed identity conflicts", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("compact-1");
    await f.archive.append(receipt);
    await f.archive.compact();
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
    assert.equal(await restarted.append(receipt), "replayed");
    await assert.rejects(restarted.append(makeReceipt("compact-1", { fingerprint: "changed" })), ReceiptConflict);
  } finally { await f.close(); }
});

test("RAR-19: cache entry and byte limits are hard bounds; evicted receipts remain on disk", async () => {
  const f = await fixture({ cacheEntries: 2, cacheBytes: 4096 });
  try {
    for (let i = 0; i < 6; i++) await f.archive.append(makeReceipt(`cache-${i}`));
    const stats = f.archive.cacheStats();
    assert.ok(stats.entries <= 2);
    assert.ok(stats.bytes <= 4096);
    const restarted = new SyntheticReceiptArchive(f.dir, { cacheEntries: 2, cacheBytes: 4096 });
    assert.equal((await restarted.lookup("cache-0"))?.txId, "cache-0");
  } finally { await f.close(); }
});

test("RAR-24: concurrent same-ID writers commit one identity only", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("race-1");
    const outcomes = await Promise.all([
      f.archive.append(receipt), f.archive.append(receipt), f.archive.append(receipt)
    ]);
    assert.equal(outcomes.filter(value => value === "committed").length, 1);
    assert.equal(outcomes.filter(value => value === "replayed").length, 2);
    assert.equal((await f.archive.verify()).generation, 1);
  } finally { await f.close(); }
});

test("RAR-24: concurrent changed identities cannot both win", async () => {
  const f = await fixture();
  try {
    const results = await Promise.allSettled([
      f.archive.append(makeReceipt("race-conflict", { fingerprint: "first" })),
      f.archive.append(makeReceipt("race-conflict", { fingerprint: "second" }))
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.filter(result => result.status === "rejected" && result.reason instanceof ReceiptConflict).length, 1);
    assert.equal((await f.archive.verify()).generation, 1);
  } finally { await f.close(); }
});

test("RAR-10: failed compaction before manifest leaves prior generation authoritative", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("compact-safe-1"));
    const failing = new SyntheticReceiptArchive(f.dir, {
      fault: point => { if (point === "afterSegmentRename") throw new Error("compact_crash"); }
    });
    await assert.rejects(failing.compact(), /compact_crash/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal((await restarted.lookup("compact-safe-1"))?.txId, "compact-safe-1");
    assert.equal((await restarted.verify()).generation, 1);
  } finally { await f.close(); }
});

test("RAR-11: crash after compaction manifest publication keeps compacted generation readable", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("compact-published-1"));
    const failing = new SyntheticReceiptArchive(f.dir, {
      fault: point => { if (point === "afterManifestRename") throw new Error("response_lost"); }
    });
    await assert.rejects(failing.compact(), /response_lost/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal((await restarted.lookup("compact-published-1"))?.txId, "compact-published-1");
    assert.equal((await restarted.verify()).generation, 2);
  } finally { await f.close(); }
});

test("RAR-16: duplicate IDs with conflicting identities in separate committed segments fail closed", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("duplicate-1"));
    const original = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    const bad = makeReceipt("duplicate-1", { fingerprint: "other" });
    const bytes = Buffer.from(JSON.stringify([bad]));
    const file = "segment-00000002-injected-duplicate.json";
    await writeFile(path.join(f.dir, file), bytes);
    original.generation++;
    original.segments.push({ file, sha256: digest(bytes) });
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify(original));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /duplicate_id_identity_conflict/);
  } finally { await f.close(); }
});

test("RAR-14: malformed manifest fails closed instead of degrading to an empty ledger", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, "manifest.json"), "{not-json");
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /manifest_invalid_json/);
  } finally { await f.close(); }
});

test("RAR-01: interrupted partial segment write is never acknowledged", async () => {
  const f = await fixture({ fault: point => { if (point === "afterSegmentPartialWrite") throw new Error("short_write"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("short-write-1")), /short_write/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("short-write-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-02: segment flush failure leaves the prior manifest authoritative", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeSegmentFlush") throw new Error("fsync_failed"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("fsync-1")), /fsync_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("fsync-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-03: segment rename failure leaves no committed receipt", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeSegmentRename") throw new Error("rename_failed"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("rename-1")), /rename_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("rename-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-07: manifest rename failure preserves the previous generation", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeManifestRename") throw new Error("manifest_rename_failed"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("manifest-rename-1")), /manifest_rename_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("manifest-rename-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-26: null and malformed manifest segment references are classified as integrity failures", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({ version: 1, generation: 1, segments: [null] }));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /manifest_invalid_segment_reference/);
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({ version: 1, generation: 1, segments: [{ file: "../outside.json", sha256: "a".repeat(64) }] }));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /manifest_invalid_segment_reference/);
  } finally { await f.close(); }
});

test("RAR-27: null and structurally incomplete receipt rows fail closed", async () => {
  const f = await fixture();
  try {
    for (const row of [null, { txId: "x" }, { ...makeReceipt("x"), baseRevision: Number.NaN }]) {
      const bytes = Buffer.from(JSON.stringify([row]));
      const file = "segment-00000001-malformed.json";
      await writeFile(path.join(f.dir, file), bytes);
      await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
        version: 1, generation: 1, segments: [{ file, sha256: digest(bytes) }]
      }));
      await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_invalid_receipt_rows/);
      await rm(path.join(f.dir, file));
    }
  } finally { await f.close(); }
});

test("RAR-28: a cached receipt cannot bypass later segment tampering", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("cache-tamper-1");
    await f.archive.append(receipt);
    assert.deepEqual(await f.archive.lookup(receipt.txId), receipt);
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    await writeFile(path.join(f.dir, manifest.segments[0].file), "[]");
    await assert.rejects(f.archive.lookup(receipt.txId), /segment_digest_mismatch/);
  } finally { await f.close(); }
});

test("RAR-29: symlinked segment references are rejected without following the target", async () => {
  const f = await fixture();
  const outside = path.join(f.dir, "..", "outside-receipt-segment.json");
  try {
    const bytes = Buffer.from(JSON.stringify([makeReceipt("symlink-1")]));
    await writeFile(outside, bytes);
    const file = "segment-00000001-symlink.json";
    await (await import("node:fs/promises")).symlink(outside, path.join(f.dir, file));
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
      version: 1, generation: 1, segments: [{ file, sha256: digest(bytes) }]
    }));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /archive_symlink_rejected/);
  } finally {
    await rm(outside, { force: true });
    await f.close();
  }
});

test("RAR-30: oversized manifest and segment files fail before full materialization", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, "manifest.json"), " ".repeat(1024 * 1024 + 1));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /manifest_oversized/);
    const bytes = Buffer.from(" ".repeat(8 * 1024 * 1024 + 1));
    const file = "segment-00000001-oversized.json";
    await writeFile(path.join(f.dir, file), bytes);
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
      version: 1, generation: 1, segments: [{ file, sha256: digest(bytes) }]
    }));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_oversized/);
  } finally { await f.close(); }
});


test("RAR-05: manifest temporary-write failure preserves the prior committed generation", async () => {
  const f = await fixture({ fault: point => {
    if (point === "afterManifestPartialWrite") throw new Error("manifest_temp_write_failed");
  } });
  try {
    const receipt = makeReceipt("manifest-temp-write-1");
    await assert.rejects(f.archive.append(receipt), /manifest_temp_write_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal((await restarted.verify()).generation, 0);
    assert.equal(await restarted.lookup(receipt.txId), undefined);
  } finally { await f.close(); }
});

test("RAR-06: manifest flush failure never promotes an uncommitted segment", async () => {
  const f = await fixture({ fault: point => {
    if (point === "beforeManifestFlush") throw new Error("manifest_flush_failed");
  } });
  try {
    const receipt = makeReceipt("manifest-flush-1");
    await assert.rejects(f.archive.append(receipt), /manifest_flush_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal((await restarted.verify()).generation, 0);
    assert.equal(await restarted.lookup(receipt.txId), undefined);
  } finally { await f.close(); }
});

test("RAR-12: simulated disk-full during compaction leaves every old segment authoritative", async () => {
  const f = await fixture();
  try {
    const first = makeReceipt("disk-full-compact-1");
    const second = makeReceipt("disk-full-compact-2");
    await f.archive.append(first);
    await f.archive.append(second);
    const before = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    assert.equal(before.generation, 2);
    assert.equal(before.segments.length, 2);

    const diskFull = new SyntheticReceiptArchive(f.dir, {
      fault: point => {
        if (point === "afterSegmentPartialWrite") throw new Error("ENOSPC");
      }
    });
    await assert.rejects(diskFull.compact(), /ENOSPC/);

    const restarted = new SyntheticReceiptArchive(f.dir);
    const after = await restarted.verify();
    assert.equal(after.generation, before.generation);
    assert.deepEqual(after.segments, before.segments);
    assert.deepEqual(await restarted.lookup(first.txId), first);
    assert.deepEqual(await restarted.lookup(second.txId), second);
  } finally { await f.close(); }
});
