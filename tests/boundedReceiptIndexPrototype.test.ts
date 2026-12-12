import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, opendir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Test-only external-memory receipt index prototype.
 *
 * The append-only JSONL journal is the source of truth. compact() scans it
 * with a bounded byte reader, creates bounded sorted runs, then merges at a
 * fixed fan-in into a fixed-width on-disk index. lookup() binary-searches
 * that index and reads only the selected journal record. No production code
 * imports this file.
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
type FaultPoint = "duringRunWrite" | "afterRunFlush" | "afterIndexEntry" | "beforeIndexRename" | "afterIndexRename" | "beforeDirectorySync" | "afterDirectorySync";
type Options = {
  // Test seam for deterministic collision qualification; defaults to SHA-256.
  hashId?: (txId: string) => Buffer;
  chunkRecords?: number;
  mergeFanIn?: number;
  readChunkBytes?: number;
  maxRecordBytes?: number;
  maxJournalBytes?: number;
  maxIndexBytes?: number;
  maxTemporaryBytes?: number;
  fault?: (point: FaultPoint) => void;
  onDirectorySync?: () => void;
};
type Entry = { hash: Buffer; offset: bigint; length: number; receiptDigest: Buffer; txId: string };

const HEADER_BYTES = 24;
const MAX_TX_ID_BYTES = 256;
const ENTRY_BYTES = 334; // hash32 + idLength2 + paddedId256 + offset8 + recordLength4 + receiptDigest32
const MAGIC = Buffer.from("REIDX001");

async function syncDirectory(directory: string) {
  const handle = await open(directory, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}
const defaultHashId = (txId: string) => createHash("sha256").update(txId, "utf8").digest();
const encodeTransactionId = (txId: string): Buffer => {
  if (typeof txId !== "string" || txId.length === 0) throw new Error("invalid_transaction_id");
  const bytes = Buffer.from(txId, "utf8");
  if (bytes.length < 1 || bytes.length > MAX_TX_ID_BYTES || bytes.toString("utf8") !== txId) {
    throw new Error("invalid_transaction_id_encoding");
  }
  return bytes;
};
const encodeEntry = (entry: Entry) => {
  const id = encodeTransactionId(entry.txId);
  if (entry.hash.length !== 32) throw new Error("index_hash_invalid");
  const out = Buffer.alloc(ENTRY_BYTES);
  entry.hash.copy(out, 0);
  out.writeUInt16BE(id.length, 32);
  id.copy(out, 34);
  out.writeBigUInt64BE(entry.offset, 290);
  out.writeUInt32BE(entry.length, 298);
  entry.receiptDigest.copy(out, 302);
  return out;
};
const decodeEntry = (raw: Buffer, hashFn: (txId: string) => Buffer): Entry => {
  if (raw.length !== ENTRY_BYTES) throw new Error("index_entry_length_invalid");
  const idLength = raw.readUInt16BE(32);
  if (idLength < 1 || idLength > MAX_TX_ID_BYTES) throw new Error("index_id_length_invalid");
  const idStorage = raw.subarray(34, 290);
  for (let i = idLength; i < idStorage.length; i++) {
    if (idStorage[i] !== 0) throw new Error("index_id_padding_invalid");
  }
  const idBytes = Buffer.from(idStorage.subarray(0, idLength));
  const txId = idBytes.toString("utf8");
  if (!Buffer.from(txId, "utf8").equals(idBytes)) throw new Error("index_id_encoding_invalid");
  const hash = Buffer.from(raw.subarray(0, 32));
  if (!hashFn(txId).equals(hash)) throw new Error("index_id_hash_mismatch");
  return {
    hash, txId, offset: raw.readBigUInt64BE(290), length: raw.readUInt32BE(298),
    receiptDigest: Buffer.from(raw.subarray(302, 334))
  };
};
// Raw fixed-width entry ordering is hash, ID byte length, ID bytes, offset.
// This keeps equal IDs adjacent while retaining distinct IDs with equal hashes.
const compareEntries = (a: Entry, b: Entry) => {
  const aId = Buffer.from(a.txId, "utf8"), bId = Buffer.from(b.txId, "utf8");
  return Buffer.compare(a.hash, b.hash) ||
    aId.length - bId.length ||
    Buffer.compare(aId, bId) ||
    (a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : 0);
};
const validReceipt = (value: unknown): value is Receipt => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const keys = ["txId", "actorId", "fingerprint", "endpoint", "method", "baseRevision", "committedAt", "outcome"];
  return Object.keys(r).length === keys.length && keys.every(k => Object.hasOwn(r, k)) &&
    ["txId", "actorId", "fingerprint", "endpoint", "method", "committedAt", "outcome"]
      .every(k => typeof r[k] === "string" && !!(r[k] as string).trim()) &&
    typeof r.txId === "string" && (() => {
      const id = Buffer.from(r.txId, "utf8");
      return id.length > 0 && id.length <= MAX_TX_ID_BYTES && id.toString("utf8") === r.txId;
    })() &&
    Number.isSafeInteger(r.baseRevision) && (r.baseRevision as number) >= 0 &&
    typeof r.committedAt === "string" && Number.isFinite(Date.parse(r.committedAt));
};
const receiptLine = (r: Receipt) => Buffer.from(JSON.stringify(r) + "\n");

class BoundedReceiptIndex {
  private readonly chunkRecords: number;
  private readonly mergeFanIn: number;
  private readonly readChunkBytes: number;
  private readonly maxRecordBytes: number;
  private readonly maxJournalBytes: number;
  private readonly maxIndexBytes: number;
  private readonly maxTemporaryBytes: number;
  private readonly idHash: (txId: string) => Buffer;
  private metrics = { maxBufferedRecords: 0, maxOpenRunReaders: 0, maxReadChunkBytes: 0, recordsIndexed: 0, lastLookupIndexReads: 0, maxRetainedRunPaths: 0 };

  constructor(private readonly dir: string, private readonly options: Options = {}) {
    this.chunkRecords = options.chunkRecords ?? 64;
    this.mergeFanIn = options.mergeFanIn ?? 4;
    this.readChunkBytes = options.readChunkBytes ?? 4096;
    this.maxRecordBytes = options.maxRecordBytes ?? 64 * 1024;
    this.maxJournalBytes = options.maxJournalBytes ?? 256 * 1024 * 1024;
    this.maxIndexBytes = options.maxIndexBytes ?? 256 * 1024 * 1024;
    this.maxTemporaryBytes = options.maxTemporaryBytes ?? 512 * 1024 * 1024;
    this.idHash = options.hashId ?? defaultHashId;
    if (!Number.isSafeInteger(this.maxTemporaryBytes) || this.maxTemporaryBytes < HEADER_BYTES + ENTRY_BYTES * 2 ||
        !Number.isSafeInteger(this.maxJournalBytes) || this.maxJournalBytes < 1 ||
        !Number.isSafeInteger(this.maxIndexBytes) || this.maxIndexBytes < HEADER_BYTES + ENTRY_BYTES ||
        !Number.isSafeInteger(this.chunkRecords) || this.chunkRecords < 1 ||
        !Number.isSafeInteger(this.mergeFanIn) || this.mergeFanIn < 2 ||
        !Number.isSafeInteger(this.readChunkBytes) || this.readChunkBytes < 1 ||
        !Number.isSafeInteger(this.maxRecordBytes) || this.maxRecordBytes < 128) {
      throw new Error("invalid_resource_bounds");
    }
  }

  private journalPath() { return path.join(this.dir, "receipts.jsonl"); }
  private lockPath() { return path.join(this.dir, ".receipt-archive.lock"); }
  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    let lock;
    try { lock = await open(this.lockPath(), "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("receipt_store_busy_or_stale_lock");
      throw error;
    }
    const token = randomUUID();
    try {
      await lock.writeFile(token, "utf8");
      await lock.sync();
      return await work();
    } finally {
      await lock.close();
      const owner = await readFile(this.lockPath(), "utf8").catch(() => "");
      if (owner === token) await rm(this.lockPath(), { force: true });
    }
  }
  private indexPath() { return path.join(this.dir, "receipt-index.bin"); }
  stats() { return { ...this.metrics, chunkRecords: this.chunkRecords, mergeFanIn: this.mergeFanIn, readChunkBytes: this.readChunkBytes }; }

  private hashTransactionId(txId: string): Buffer {
    const digest = this.idHash(txId);
    if (!Buffer.isBuffer(digest) || digest.length !== 32) throw new Error("transaction_id_hash_invalid");
    return digest;
  }

  async append(receipt: Receipt) {
    return this.withLock(async () => {
      if (!validReceipt(receipt)) throw new Error("invalid_receipt");
      const bytes = receiptLine(receipt);
      if (bytes.length > this.maxRecordBytes) throw new Error("receipt_oversized");
      const current = await stat(this.journalPath()).catch(() => undefined);
      if ((current?.size ?? 0) + bytes.length > this.maxJournalBytes) throw new Error("journal_capacity_exceeded");
      const handle = await open(this.journalPath(), constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY, 0o600);
      try {
        const result = await handle.write(bytes);
        if (result.bytesWritten !== bytes.length) throw new Error("journal_append_short_write");
        await handle.sync();
      } finally { await handle.close(); }
      await rm(this.indexPath(), { force: true });
    });
  }

  private async *readLinesBounded(file: string): AsyncGenerator<{ line: Buffer; offset: bigint }> {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let carry = Buffer.alloc(0);
    let offset = 0n;
    try {
      const buffer = Buffer.alloc(this.readChunkBytes);
      while (true) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        this.metrics.maxReadChunkBytes = Math.max(this.metrics.maxReadChunkBytes, bytesRead);
        const combined = carry.length ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : Buffer.from(buffer.subarray(0, bytesRead));
        let start = 0;
        for (let i = 0; i < combined.length; i++) {
          if (combined[i] !== 10) continue;
          const line = combined.subarray(start, i);
          if (line.length > this.maxRecordBytes) throw new Error("journal_record_oversized");
          yield { line: Buffer.from(line), offset };
          offset += BigInt(line.length + 1);
          start = i + 1;
        }
        carry = Buffer.from(combined.subarray(start));
        if (carry.length > this.maxRecordBytes) throw new Error("journal_record_oversized");
      }
      if (carry.length) {
        if (carry.length > this.maxRecordBytes) throw new Error("journal_record_oversized");
        yield { line: carry, offset };
      }
    } finally { await handle.close(); }
  }

  private async writeRun(entries: Entry[], file: string) {
    entries.sort(compareEntries);
    const handle = await open(file, "wx", 0o600);
    try {
      for (let i = 0; i < entries.length; i++) {
        await handle.write(encodeEntry(entries[i]));
        if (i === 0) this.options.fault?.("duringRunWrite");
      }
      await handle.sync();
    } finally { await handle.close(); }
    this.options.fault?.("afterRunFlush");
  }

  private async readEntry(handle: Awaited<ReturnType<typeof open>>, index: number): Promise<Buffer | undefined> {
    const raw = Buffer.alloc(ENTRY_BYTES);
    const { bytesRead } = await handle.read(raw, 0, ENTRY_BYTES, index * ENTRY_BYTES);
    if (!bytesRead) return undefined;
    if (bytesRead !== ENTRY_BYTES) throw new Error("truncated_index_run");
    return raw;
  }

  private async mergeGroup(inputs: string[], output: string) {
    const handles = await Promise.all(inputs.map(file => open(file, constants.O_RDONLY | constants.O_NOFOLLOW)));
    this.metrics.maxOpenRunReaders = Math.max(this.metrics.maxOpenRunReaders, handles.length);
    const positions = handles.map(() => 0);
    const current = await Promise.all(handles.map((h, i) => this.readEntry(h, positions[i])));
    const out = await open(output, "wx", 0o600);
    try {
      while (true) {
        let selected = -1;
        for (let i = 0; i < current.length; i++) {
          if (!current[i]) continue;
          if (selected < 0 || Buffer.compare(current[i]!, current[selected]!) < 0) selected = i;
        }
        if (selected < 0) break;
        await out.write(current[selected]!);
        positions[selected]++;
        current[selected] = await this.readEntry(handles[selected], positions[selected]);
      }
      await out.sync();
    } finally {
      await out.close();
      await Promise.all(handles.map(h => h.close()));
    }
  }

  private async readReceiptAt(handle: Awaited<ReturnType<typeof open>>, entry: Entry): Promise<Receipt> {
    if (entry.length < 3 || entry.length > this.maxRecordBytes) throw new Error("index_record_length_invalid");
    const bytes = Buffer.alloc(entry.length);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, Number(entry.offset));
    if (bytesRead !== bytes.length) throw new Error("journal_record_truncated");
    if (!createHash("sha256").update(bytes).digest().equals(entry.receiptDigest)) throw new Error("journal_receipt_digest_mismatch");
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("journal_record_invalid_json"); }
    if (!validReceipt(parsed) || parsed.txId !== entry.txId || !this.hashTransactionId(parsed.txId).equals(entry.hash)) throw new Error("index_journal_mismatch");
    return parsed;
  }

  async compact() {
    return this.withLock(() => this.compactLocked());
  }

  private async compactLocked() {
    const journalStat = await stat(this.journalPath()).catch(() => undefined);
    if (!journalStat?.isFile()) throw new Error("journal_missing");
    let runCount = 0;
    let chunk: Entry[] = [];
    let count = 0;
    try {
      for await (const item of this.readLinesBounded(this.journalPath())) {
        if (!item.line.length) throw new Error("journal_empty_record");
        let parsed: unknown;
        try { parsed = JSON.parse(item.line.toString("utf8")); } catch { throw new Error("journal_invalid_json"); }
        if (!validReceipt(parsed)) throw new Error("journal_invalid_receipt");
        const entry: Entry = { hash: this.hashTransactionId(parsed.txId), offset: item.offset, length: item.line.length, receiptDigest: createHash("sha256").update(item.line).digest(), txId: parsed.txId };
        chunk.push(entry);
        count++;
        if (HEADER_BYTES + count * ENTRY_BYTES > this.maxIndexBytes) throw new Error("index_capacity_exceeded");
        // Conservative peak: current runs plus a merged run or final index can coexist.
        if (HEADER_BYTES + count * ENTRY_BYTES * 2 > this.maxTemporaryBytes) throw new Error("temporary_capacity_exceeded");
        this.metrics.maxBufferedRecords = Math.max(this.metrics.maxBufferedRecords, chunk.length);
        if (chunk.length >= this.chunkRecords) {
          const run = path.join(this.dir, ".receipt-run-" + runCount);
          await this.writeRun(chunk, run);
          runCount++;
          chunk = [];
        }
      }
      if (chunk.length) {
        const run = path.join(this.dir, ".receipt-run-" + runCount);
        await this.writeRun(chunk, run);
        runCount++;
      }

      // Multi-pass merge: retain only counts/prefixes, never an archive-sized path array.
      let currentPrefix = ".receipt-run-";
      let currentCount = runCount;
      let pass = 0;
      while (currentCount > this.mergeFanIn) {
        let nextCount = 0;
        for (let i = 0; i < currentCount; i += this.mergeFanIn) {
          const group: string[] = [];
          for (let j = i; j < Math.min(i + this.mergeFanIn, currentCount); j++) {
            group.push(path.join(this.dir, currentPrefix + j));
            this.metrics.maxRetainedRunPaths = Math.max(this.metrics.maxRetainedRunPaths, group.length);
          }
          const merged = path.join(this.dir, ".receipt-merge-" + pass + "-" + nextCount);
          await this.mergeGroup(group, merged);
          await Promise.all(group.map(file => rm(file, { force: true })));
          nextCount++;
        }
        currentPrefix = ".receipt-merge-" + pass + "-";
        currentCount = nextCount;
        pass++;
      }

      const indexTmp = path.join(this.dir, ".receipt-index-" + randomUUID() + ".tmp");
      const index = await open(indexTmp, "wx", 0o600);
      const header = Buffer.alloc(HEADER_BYTES);
      MAGIC.copy(header, 0);
      header.writeUInt32BE(2, 8);
      header.writeUInt32BE(count, 12);
      header.writeBigUInt64BE(BigInt(journalStat.size), 16);
      try {
        await index.write(header, 0, header.length, 0);
        let outPosition = HEADER_BYTES;
        const readers = await Promise.all(Array.from({ length: currentCount }, (_, i) => open(path.join(this.dir, currentPrefix + i), constants.O_RDONLY | constants.O_NOFOLLOW)));
        this.metrics.maxOpenRunReaders = Math.max(this.metrics.maxOpenRunReaders, readers.length);
        const positions = readers.map(() => 0);
        const current = await Promise.all(readers.map((h, i) => this.readEntry(h, positions[i])));
        const journal = await open(this.journalPath(), constants.O_RDONLY | constants.O_NOFOLLOW);
        let previous: Receipt | undefined;
        let previousHash: Buffer | undefined;
        try {
          while (true) {
            let selected = -1;
            for (let i = 0; i < current.length; i++) {
              if (!current[i]) continue;
              if (selected < 0 || Buffer.compare(current[i]!, current[selected]!) < 0) selected = i;
            }
            if (selected < 0) break;
            const decoded = decodeEntry(current[selected]!, this.hashTransactionId.bind(this));
            const receipt = await this.readReceiptAt(journal, decoded);
            if (previousHash?.equals(decoded.hash) && previous?.txId === receipt.txId) {
              throw new Error("duplicate_receipt_id");
            }
            previous = receipt;
            previousHash = Buffer.from(decoded.hash);
            await index.write(current[selected]!, 0, ENTRY_BYTES, outPosition);
            outPosition += ENTRY_BYTES;
            this.options.fault?.("afterIndexEntry");
            positions[selected]++;
            current[selected] = await this.readEntry(readers[selected], positions[selected]);
          }
        } finally {
          await journal.close();
          await Promise.all(readers.map(h => h.close()));
        }
        await index.sync();
      } finally { await index.close(); }

      this.options.fault?.("beforeIndexRename");
      await rename(indexTmp, this.indexPath());
      this.options.fault?.("afterIndexRename");
      this.options.fault?.("beforeDirectorySync");
      await syncDirectory(this.dir);
      this.options.onDirectorySync?.();
      this.options.fault?.("afterDirectorySync");
      this.metrics.recordsIndexed = count;
    } finally {
      // Stream directory entries: cleanup memory does not scale with run count.
      const directory = await opendir(this.dir);
      for await (const entry of directory) {
        const name = entry.name;
        if (name.startsWith(".receipt-merge-") || (name.startsWith(".receipt-index-") && name.endsWith(".tmp")) || name.startsWith(".receipt-run-")) {
          await rm(path.join(this.dir, name), { force: true });
        }
      }
    }
  }

  async lookup(txId: string): Promise<Receipt | undefined> {
    return this.withLock(() => this.lookupLocked(txId));
  }

  private async lookupLocked(txId: string): Promise<Receipt | undefined> {
    encodeTransactionId(txId);
    const index = await open(this.indexPath(), constants.O_RDONLY | constants.O_NOFOLLOW);
    const journal = await open(this.journalPath(), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const header = Buffer.alloc(HEADER_BYTES);
      const { bytesRead } = await index.read(header, 0, HEADER_BYTES, 0);
      if (bytesRead !== HEADER_BYTES || !header.subarray(0, 8).equals(MAGIC) || header.readUInt32BE(8) !== 2) {
        throw new Error("index_header_invalid");
      }
      const count = header.readUInt32BE(12);
      const indexedJournalSize = header.readBigUInt64BE(16);
      const journalStat = await journal.stat();
      if (BigInt(journalStat.size) !== indexedJournalSize) throw new Error("index_stale");
      const expectedIndexSize = HEADER_BYTES + count * ENTRY_BYTES;
      if ((await index.stat()).size !== expectedIndexSize) throw new Error("index_size_invalid");
      const target = this.hashTransactionId(txId);
      let indexReads = 0;
      let low = 0, high = count;
      // Lower-bound binary search over fixed-width disk records.
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        const raw = Buffer.alloc(ENTRY_BYTES);
        const read = await index.read(raw, 0, ENTRY_BYTES, HEADER_BYTES + mid * ENTRY_BYTES);
        indexReads++;
        if (read.bytesRead !== ENTRY_BYTES) throw new Error("index_truncated");
        if (Buffer.compare(raw.subarray(0, 32), target) < 0) low = mid + 1;
        else high = mid;
      }
      // Scan the equal-hash run one record at a time and compare the full ID.
      for (let i = low; i < count; i++) {
        const raw = Buffer.alloc(ENTRY_BYTES);
        const read = await index.read(raw, 0, ENTRY_BYTES, HEADER_BYTES + i * ENTRY_BYTES);
        indexReads++;
        if (read.bytesRead !== ENTRY_BYTES) throw new Error("index_truncated");
        if (!raw.subarray(0, 32).equals(target)) break;
        const receipt = await this.readReceiptAt(journal, decodeEntry(raw, this.hashTransactionId.bind(this)));
        if (receipt.txId === txId) { this.metrics.lastLookupIndexReads = indexReads; return receipt; }
      }
      this.metrics.lastLookupIndexReads = indexReads;
      // The index is a derived accelerator, not the authority. A miss must
      // not become a false negative if an entry's hash bytes were corrupted
      // and binary search skipped its slot. Fall back to a bounded journal
      // scan; positive lookups retain logarithmic index access.
      for await (const item of this.readLinesBounded(this.journalPath())) {
        if (!item.line.length) throw new Error("journal_empty_record");
        let parsed: unknown;
        try { parsed = JSON.parse(item.line.toString("utf8")); }
        catch { throw new Error("journal_invalid_json"); }
        if (!validReceipt(parsed)) throw new Error("journal_invalid_receipt");
        if (parsed.txId === txId) return parsed;
      }
      return undefined;
    } finally {
      await journal.close();
      await index.close();
    }
  }
}

const makeReceipt = (txId: string, n = 0): Receipt => ({
  txId, actorId: "actor-" + (n % 7), fingerprint: "fingerprint-" + n,
  endpoint: "/api/offline/sync", method: "POST", baseRevision: n,
  committedAt: "2026-12-12T00:00:00.000Z", outcome: "committed-" + n
});
async function fixture(options: Options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-bounded-index-"));
  return { dir, index: new BoundedReceiptIndex(dir, options), close: () => rm(dir, { recursive: true, force: true }) };
}

test("BRI-01: many historical receipts remain exactly searchable after bounded external compaction and restart", async () => {
  const f = await fixture({ chunkRecords: 17, mergeFanIn: 3, readChunkBytes: 257, maxRecordBytes: 4096 });
  try {
    for (let i = 0; i < 1207; i++) {
      await f.index.append(makeReceipt("historical-" + String(i).padStart(5, "0"), i));
    }
    await f.index.compact();
    const restarted = new BoundedReceiptIndex(f.dir, { chunkRecords: 17, mergeFanIn: 3, readChunkBytes: 257, maxRecordBytes: 4096 });
    for (let i = 0; i < 1207; i++) {
      const id = "historical-" + String(i).padStart(5, "0");
      assert.deepEqual(await restarted.lookup(id), makeReceipt(id, i), "exact receipt " + id);
    }
    assert.equal(await restarted.lookup("not-present"), undefined);
    const stats = f.index.stats();
    assert.ok(restarted.stats().lastLookupIndexReads <= 12, "lookup must use logarithmic index reads, not scan the archive");
    assert.ok(stats.maxBufferedRecords <= 17);
    assert.ok(stats.maxOpenRunReaders <= 3);
    assert.ok(stats.maxRetainedRunPaths <= 3, "compaction must not retain an archive-sized run-path list");
    assert.ok(stats.maxReadChunkBytes <= 257);
    assert.equal(stats.recordsIndexed, 1207);
  } finally { await f.close(); }
});

test("BRI-02: appending after compaction invalidates the old index instead of returning stale history", async () => {
  const f = await fixture();
  try {
    await f.index.append(makeReceipt("before"));
    await f.index.compact();
    await f.index.append(makeReceipt("after"));
    await assert.rejects(f.index.lookup("before"), /ENOENT/);
    await f.index.compact();
    assert.equal((await f.index.lookup("before"))?.txId, "before");
    assert.equal((await f.index.lookup("after"))?.txId, "after");
  } finally { await f.close(); }
});

test("BRI-03: compaction interruption before index publication leaves no falsely current index", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeIndexRename") throw new Error("injected_before_publish"); } });
  try {
    await f.index.append(makeReceipt("recover-me"));
    await assert.rejects(f.index.compact(), /injected_before_publish/);
    await assert.rejects(f.index.lookup("recover-me"));
    const recovered = new BoundedReceiptIndex(f.dir);
    await recovered.compact();
    assert.equal((await recovered.lookup("recover-me"))?.txId, "recover-me");
  } finally { await f.close(); }
});

test("BRI-04: duplicate transaction IDs are rejected during external merge", async () => {
  const f = await fixture({ chunkRecords: 1, mergeFanIn: 2 });
  try {
    await f.index.append(makeReceipt("duplicate", 1));
    await f.index.append(makeReceipt("duplicate", 2));
    await assert.rejects(f.index.compact(), /duplicate_receipt_id/);
  } finally { await f.close(); }
});

test("BRI-05: oversized journal records are rejected by the bounded reader", async () => {
  const f = await fixture({ readChunkBytes: 64, maxRecordBytes: 512 });
  try {
    await f.index.append(makeReceipt("small"));
    const handle = await open(path.join(f.dir, "receipts.jsonl"), "a");
    try { await handle.write(Buffer.alloc(1024, 65)); await handle.write(Buffer.from("\n")); } finally { await handle.close(); }
    await assert.rejects(f.index.compact(), /journal_record_oversized/);
  } finally { await f.close(); }
});

test("BRI-06: an injected post-publication interruption still leaves a complete searchable index", async () => {
  const f = await fixture({ fault: point => { if (point === "afterIndexRename") throw new Error("response_lost_after_publish"); } });
  try {
    await f.index.append(makeReceipt("published"));
    await assert.rejects(f.index.compact(), /response_lost_after_publish/);
    const restarted = new BoundedReceiptIndex(f.dir);
    assert.equal((await restarted.lookup("published"))?.txId, "published");
  } finally { await f.close(); }
});

test("BRI-06A: index rename is followed by a real directory sync before compaction reports success", async () => {
  let directorySyncs = 0;
  const f = await fixture({ onDirectorySync: () => { directorySyncs++; } });
  try {
    await f.index.append(makeReceipt("directory-sync"));
    await f.index.compact();
    assert.equal(directorySyncs, 1);
    assert.equal((await f.index.lookup("directory-sync"))?.txId, "directory-sync");
  } finally { await f.close(); }
});

test("BRI-06B: directory-sync failure after rename reports failure but leaves a complete, verifiable index", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeDirectorySync") throw new Error("injected_directory_sync_failure"); } });
  try {
    await f.index.append(makeReceipt("directory-sync-failure"));
    await assert.rejects(f.index.compact(), /injected_directory_sync_failure/);
    const restarted = new BoundedReceiptIndex(f.dir);
    assert.equal((await restarted.lookup("directory-sync-failure"))?.txId, "directory-sync-failure");
  } finally { await f.close(); }
});

test("BRI-07: lookup rejects a journal receipt whose bytes changed after index publication", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("tamper-detected", 5);
    await f.index.append(receipt);
    await f.index.compact();
    const journal = path.join(f.dir, "receipts.jsonl");
    const original = await readFile(journal, "utf8");
    const altered = original.replace("fingerprint-5", "fingerprint-X");
    assert.notEqual(altered, original);
    const handle = await open(journal, "w");
    try { await handle.writeFile(altered); await handle.sync(); } finally { await handle.close(); }
    await assert.rejects(f.index.lookup(receipt.txId), /journal_receipt_digest_mismatch/);
  } finally { await f.close(); }
});

test("BRI-08: interrupted external-run creation never publishes a partial index", async () => {
  const f = await fixture({ chunkRecords: 2, fault: point => { if (point === "afterRunFlush") throw new Error("run_flush_interrupted"); } });
  try {
    await f.index.append(makeReceipt("run-1", 1));
    await f.index.append(makeReceipt("run-2", 2));
    await f.index.append(makeReceipt("run-3", 3));
    await assert.rejects(f.index.compact(), /run_flush_interrupted/);
    await assert.rejects(f.index.lookup("run-1"));
    const recovered = new BoundedReceiptIndex(f.dir, { chunkRecords: 2 });
    await recovered.compact();
    assert.equal((await recovered.lookup("run-3"))?.txId, "run-3");
  } finally { await f.close(); }
});

test("BRI-09: cross-instance writers are fenced by an exclusive archive lock", async () => {
  const f = await fixture();
  try {
    const lock = await open(path.join(f.dir, ".receipt-archive.lock"), "wx", 0o600);
    try {
      await lock.writeFile("simulated-live-writer");
      await assert.rejects(f.index.append(makeReceipt("blocked")), /receipt_store_busy_or_stale_lock/);
      await assert.rejects(f.index.compact(), /receipt_store_busy_or_stale_lock/);
      assert.equal(await stat(path.join(f.dir, "receipts.jsonl")).then(() => true).catch(() => false), false);
    } finally { await lock.close(); }
  } finally { await f.close(); }
});

test("BRI-10: stale lock after simulated process crash fails closed and requires explicit recovery", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, ".receipt-archive.lock"), "orphaned-process-token");
    await assert.rejects(f.index.append(makeReceipt("must-not-append")), /receipt_store_busy_or_stale_lock/);
    assert.equal(await readFile(path.join(f.dir, ".receipt-archive.lock"), "utf8"), "orphaned-process-token");
  } finally { await f.close(); }
});

test("BRI-11: journal capacity is checked before appending and preserves prior bytes", async () => {
  const first = makeReceipt("capacity-first");
  const bytes = receiptLine(first).length;
  const f = await fixture({ maxJournalBytes: bytes });
  try {
    await f.index.append(first);
    const before = await readFile(path.join(f.dir, "receipts.jsonl"));
    await assert.rejects(f.index.append(makeReceipt("capacity-second")), /journal_capacity_exceeded/);
    assert.deepEqual(await readFile(path.join(f.dir, "receipts.jsonl")), before);
  } finally { await f.close(); }
});

test("BRI-12: index capacity is preflighted and no partial index is published", async () => {
  const f = await fixture({ chunkRecords: 1, maxIndexBytes: HEADER_BYTES + ENTRY_BYTES });
  try {
    await f.index.append(makeReceipt("index-capacity-1"));
    await f.index.append(makeReceipt("index-capacity-2"));
    await assert.rejects(f.index.compact(), /index_capacity_exceeded/);
    await assert.rejects(f.index.lookup("index-capacity-1"));
    assert.equal((await readFile(path.join(f.dir, "receipts.jsonl"), "utf8")).split("\n").filter(Boolean).length, 2);
  } finally { await f.close(); }
});

test("BRI-13: simulated ENOSPC during sorted-run writing cleans partial runs and preserves the journal", async () => {
  const f = await fixture({ chunkRecords: 2, fault: point => { if (point === "duringRunWrite") throw new Error("ENOSPC_run"); } });
  try {
    await f.index.append(makeReceipt("disk-full-run-1", 1));
    await f.index.append(makeReceipt("disk-full-run-2", 2));
    const before = await readFile(path.join(f.dir, "receipts.jsonl"));
    await assert.rejects(f.index.compact(), /ENOSPC_run/);
    assert.deepEqual(await readFile(path.join(f.dir, "receipts.jsonl")), before);
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".receipt-run-")), false);
    await assert.rejects(f.index.lookup("disk-full-run-1"));
  } finally { await f.close(); }
});

test("BRI-14: simulated ENOSPC while writing the final index never publishes a partial index", async () => {
  const f = await fixture({ chunkRecords: 1, fault: point => { if (point === "afterIndexEntry") throw new Error("ENOSPC_index"); } });
  try {
    await f.index.append(makeReceipt("disk-full-index-1", 1));
    await f.index.append(makeReceipt("disk-full-index-2", 2));
    const before = await readFile(path.join(f.dir, "receipts.jsonl"));
    await assert.rejects(f.index.compact(), /ENOSPC_index/);
    assert.deepEqual(await readFile(path.join(f.dir, "receipts.jsonl")), before);
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".receipt-index-") && name.endsWith(".tmp")), false);
    await assert.rejects(f.index.lookup("disk-full-index-1"));
  } finally { await f.close(); }
});

test("BRI-15: conservative temporary-space budget rejects before creating unbounded runs", async () => {
  const f = await fixture({ chunkRecords: 1, maxTemporaryBytes: HEADER_BYTES + ENTRY_BYTES * 2 });
  try {
    await f.index.append(makeReceipt("temp-budget-1", 1));
    await f.index.append(makeReceipt("temp-budget-2", 2));
    await assert.rejects(f.index.compact(), /temporary_capacity_exceeded/);
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".receipt-run-") || name.startsWith(".receipt-merge-")), false);
    assert.equal((await readFile(path.join(f.dir, "receipts.jsonl"), "utf8")).split("\n").filter(Boolean).length, 2);
  } finally { await f.close(); }
});


test("BRI-16: distinct transaction IDs with a forced identical hash remain independently searchable", async () => {
  const forcedHash = () => Buffer.alloc(32, 0x5a);
  const f = await fixture({ chunkRecords: 1, mergeFanIn: 2, hashId: forcedHash });
  try {
    await f.index.append(makeReceipt("collision-alpha", 1));
    await f.index.append(makeReceipt("collision-beta", 2));
    await f.index.compact();
    const restarted = new BoundedReceiptIndex(f.dir, { hashId: forcedHash });
    assert.equal((await restarted.lookup("collision-alpha"))?.outcome, "committed-1");
    assert.equal((await restarted.lookup("collision-beta"))?.outcome, "committed-2");
  } finally { await f.close(); }
});

test("BRI-17: duplicate IDs are rejected even when colliding IDs intervene in journal order", async () => {
  const forcedHash = () => Buffer.alloc(32, 0x33);
  const f = await fixture({ chunkRecords: 1, mergeFanIn: 2, hashId: forcedHash });
  try {
    await f.index.append(makeReceipt("same-id", 1));
    await f.index.append(makeReceipt("other-id", 2));
    await f.index.append(makeReceipt("same-id", 3));
    await assert.rejects(f.index.compact(), /duplicate_receipt_id/);
  } finally { await f.close(); }
});

test("BRI-18: transaction IDs at the 256-byte UTF-8 boundary are accepted exactly", async () => {
  const f = await fixture();
  try {
    const id = "é".repeat(128);
    assert.equal(Buffer.byteLength(id, "utf8"), 256);
    await f.index.append(makeReceipt(id));
    await f.index.compact();
    assert.equal((await f.index.lookup(id))?.txId, id);
  } finally { await f.close(); }
});

test("BRI-19: transaction IDs over 256 UTF-8 bytes are rejected before journal mutation", async () => {
  const f = await fixture();
  try {
    await f.index.append(makeReceipt("before-limit"));
    const before = await readFile(path.join(f.dir, "receipts.jsonl"));
    await assert.rejects(f.index.append(makeReceipt("é".repeat(129))), /invalid_receipt/);
    assert.deepEqual(await readFile(path.join(f.dir, "receipts.jsonl")), before);
  } finally { await f.close(); }
});

test("BRI-20: tampered ID bytes are rejected by index decoding", async () => {
  const f = await fixture();
  try {
    await f.index.append(makeReceipt("tamper-id"));
    await f.index.compact();
    const p = path.join(f.dir, "receipt-index.bin");
    const bytes = await readFile(p);
    bytes[HEADER_BYTES + 34] = bytes[HEADER_BYTES + 34] ^ 1;
    await writeFile(p, bytes);
    await assert.rejects(f.index.lookup("tamper-id"), /index_id_hash_mismatch|index_id_encoding_invalid/);
  } finally { await f.close(); }
});

test("BRI-24: a corrupted index hash cannot hide a journal-authoritative receipt", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("hash-tamper-fallback", 24);
    await f.index.append(receipt);
    await f.index.compact();
    const p = path.join(f.dir, "receipt-index.bin");
    const bytes = await readFile(p);
    // Corrupt the first hash byte so lower-bound search skips the entry.
    bytes[HEADER_BYTES] = bytes[HEADER_BYTES] ^ 0x80;
    await writeFile(p, bytes);
    const restarted = new BoundedReceiptIndex(f.dir);
    assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
  } finally { await f.close(); }
});

test("BRI-21: invalid ID length and non-zero ID padding are rejected", async t => {
  await t.test("invalid ID length", async () => {
    const f = await fixture();
    try {
      await f.index.append(makeReceipt("bad-length"));
      await f.index.compact();
      const p = path.join(f.dir, "receipt-index.bin");
      const bytes = await readFile(p);
      bytes.writeUInt16BE(257, HEADER_BYTES + 32);
      await writeFile(p, bytes);
      await assert.rejects(f.index.lookup("bad-length"), /index_id_length_invalid/);
    } finally { await f.close(); }
  });
  await t.test("non-zero padding", async () => {
    const f = await fixture();
    try {
      await f.index.append(makeReceipt("pad"));
      await f.index.compact();
      const p = path.join(f.dir, "receipt-index.bin");
      const bytes = await readFile(p);
      bytes[HEADER_BYTES + 34 + Buffer.byteLength("pad")] = 1;
      await writeFile(p, bytes);
      await assert.rejects(f.index.lookup("pad"), /index_id_padding_invalid/);
    } finally { await f.close(); }
  });
});

test("BRI-22: a v1 index is rejected and rebuilt from the authoritative journal", async () => {
  const f = await fixture();
  try {
    await f.index.append(makeReceipt("v1-rebuild"));
    await f.index.compact();
    const p = path.join(f.dir, "receipt-index.bin");
    const bytes = await readFile(p);
    bytes.writeUInt32BE(1, 8);
    await writeFile(p, bytes);
    await assert.rejects(f.index.lookup("v1-rebuild"), /index_header_invalid/);
    await f.index.compact();
    assert.equal((await f.index.lookup("v1-rebuild"))?.txId, "v1-rebuild");
  } finally { await f.close(); }
});

test("BRI-23: interruption before publication preserves journal; interruption after publication leaves a verifiable v2 index", async t => {
  await t.test("before publication", async () => {
    const f = await fixture({ fault: point => { if (point === "beforeIndexRename") throw new Error("v2_pre_publish_crash"); } });
    try {
      await f.index.append(makeReceipt("v2-before"));
      await assert.rejects(f.index.compact(), /v2_pre_publish_crash/);
      assert.equal((await readFile(path.join(f.dir, "receipts.jsonl"), "utf8")).includes("v2-before"), true);
      await assert.rejects(f.index.lookup("v2-before"));
    } finally { await f.close(); }
  });
  await t.test("after publication", async () => {
    const f = await fixture({ fault: point => { if (point === "afterIndexRename") throw new Error("v2_post_publish_ack_lost"); } });
    try {
      await f.index.append(makeReceipt("v2-after"));
      await assert.rejects(f.index.compact(), /v2_post_publish_ack_lost/);
      const restarted = new BoundedReceiptIndex(f.dir);
      assert.equal((await restarted.lookup("v2-after"))?.txId, "v2-after");
    } finally { await f.close(); }
  });
});


// Opt-in qualification benchmark. It is deliberately excluded from the normal
// test suite because the 1,000,000-row run is disk- and time-intensive.
// Run: RECEIPT_INDEX_MEMORY_BENCHMARK=1 bunx tsx --test tests/boundedReceiptIndexPrototype.test.ts
// Add 1m only after reviewing available disk/time: RECEIPT_INDEX_MEMORY_INCLUDE_1M=1
test("BRI-MEM: opt-in RSS/heap benchmark streams synthetic archives without retaining expected rows", {
  skip: process.env.RECEIPT_INDEX_MEMORY_BENCHMARK !== "1"
}, async t => {
  const counts = process.env.RECEIPT_INDEX_MEMORY_INCLUDE_1M === "1"
    ? [10_000, 100_000, 1_000_000]
    : [10_000, 100_000];
  const sample = () => {
    const m = process.memoryUsage();
    return { rss: m.rss, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers };
  };
  for (const count of counts) {
    await t.test(String(count) + " receipts", async () => {
      const f = await fixture({
        chunkRecords: 128,
        mergeFanIn: 8,
        readChunkBytes: 64 * 1024,
        maxRecordBytes: 4096,
        maxJournalBytes: 1024 * 1024 * 1024,
        maxIndexBytes: 512 * 1024 * 1024,
        maxTemporaryBytes: 1024 * 1024 * 1024
      });
      let peak = sample();
      const capture = () => {
        const now = sample();
        peak = {
          rss: Math.max(peak.rss, now.rss),
          heapUsed: Math.max(peak.heapUsed, now.heapUsed),
          external: Math.max(peak.external, now.external),
          arrayBuffers: Math.max(peak.arrayBuffers, now.arrayBuffers)
        };
      };
      const sampler = setInterval(capture, 20);
      sampler.unref?.();
      try {
        const baseline = sample();
        const journal = await open(path.join(f.dir, "receipts.jsonl"), "wx", 0o600);
        try {
          // Generate and write one receipt at a time. No expected-row array or
          // transaction-ID Map is kept in memory.
          for (let i = 0; i < count; i++) {
            const id = "mem-" + String(i).padStart(8, "0");
            const bytes = receiptLine(makeReceipt(id, i));
            const written = await journal.write(bytes);
            if (written.bytesWritten !== bytes.length) throw new Error("benchmark_journal_short_write");
            if ((i & 1023) === 0) capture();
          }
          await journal.sync();
        } finally { await journal.close(); }
        capture();
        const afterJournal = sample();
        await f.index.compact();
        capture();
        const afterCompact = sample();
        const selected = count - 1;
        const expectedId = "mem-" + String(selected).padStart(8, "0");
        const found = await f.index.lookup(expectedId);
        assert.deepEqual(found, makeReceipt(expectedId, selected));
        capture();
        const afterLookup = sample();
        const stats = f.index.stats();
        assert.equal(stats.recordsIndexed, count);
        assert.ok(stats.maxBufferedRecords <= 128);
        assert.ok(stats.maxOpenRunReaders <= 8);
        assert.ok(stats.maxRetainedRunPaths <= 8);
        assert.ok(stats.maxReadChunkBytes <= 64 * 1024);
        // Emit raw byte counts; no machine-specific pass/fail memory threshold
        // is asserted until repeatable CI baselines have been collected.
        process.stdout.write("[BRI-MEM] " + JSON.stringify({
          records: count,
          baseline,
          afterJournal,
          afterCompact,
          afterLookup,
          sampledPeak: peak,
          structuralBounds: {
            maxBufferedRecords: stats.maxBufferedRecords,
            maxOpenRunReaders: stats.maxOpenRunReaders,
            maxRetainedRunPaths: stats.maxRetainedRunPaths,
            maxReadChunkBytes: stats.maxReadChunkBytes
          }
        }) + "\n");
      } finally {
        clearInterval(sampler);
        await f.close();
      }
    });
  }
});
