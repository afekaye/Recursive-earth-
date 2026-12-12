import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, mkdir, open, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
const require = createRequire(import.meta.url);
import { withReceiptWriterLock } from "./helpers/receiptWriterLock.mjs";
import { isPinnedDirectoryCapability, openTrustedDirectoryChain } from "./helpers/pinnedArchiveFs.mjs";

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
type Manifest =
  | { version: 2; generation: number; segments: SegmentRef[] }
  | { version: 3; generation: number; segments: SegmentRef[]; baseSegmentCount: number };
type FaultPoint = "afterSegmentPartialWrite" | "beforeSegmentFlush" | "beforeSegmentRename" | "afterSegmentRename" | "afterManifestPartialWrite" | "beforeManifestFlush" | "beforeManifestRename" | "afterManifestRename" | "beforeSegmentDirectorySync" | "afterSegmentDirectorySync" | "beforeManifestDirectorySync" | "afterManifestDirectorySync" | "afterRestoreSegmentRename" | "beforeRestoreSegmentDirectorySync" | "afterRestoreSegmentDirectorySync" | "diskFullDuringSegmentWrite" | "afterDuplicateRunFlush" | "beforeDuplicateMergeFlush" | "afterDuplicateMergeFlush" | "beforeBackupSegmentRename" | "afterBackupSegmentRename" | "beforeBackupSegmentsDirectorySync" | "afterBackupSegmentsDirectorySync" | "beforeBackupManifestRename" | "afterBackupManifestRename" | "beforeBackupManifestDirectorySync" | "afterBackupManifestDirectorySync";
type ArchiveOptions = { cacheEntries?: number; cacheBytes?: number; maxSegmentBytes?: number; maxSegmentRecords?: number; maxDuplicateRunBytes?: number; duplicateMergeFanIn?: number; fault?: (point: FaultPoint) => void };
type NativeArchiveBackend = {
  verify(): Promise<Manifest>;
  lookup(txId: string): Promise<Receipt | undefined>;
  append(receipt: Receipt): Promise<"committed" | "replayed">;
  exportBackup(destinationRoot: object): Promise<Manifest>;
  restoreBackup(sourceRoot: object): Promise<Manifest>;
  compact(): Promise<Manifest>;
  close(): Promise<void>;
};

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const canonical = (r: Receipt) => JSON.stringify(r);
const MAX_SEGMENTS_BEFORE_COMPACTION = 8; // delta segments only; compacted base segments do not trigger repeated compaction
const MAX_SEGMENT_REFERENCES = 20_000;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;
const MAX_SEGMENT_RECORDS = 10_000;
const MAX_RECEIPT_RECORD_BYTES = 64 * 1024;
const MAX_DUPLICATE_RUN_RECORD_BYTES = MAX_RECEIPT_RECORD_BYTES * 2 + 512;
const DEFAULT_DUPLICATE_RUN_BYTES = 1024 * 1024;
const MAX_DUPLICATE_RUN_LEVELS = 32;
const identityCanonical = (r: Receipt) => JSON.stringify([
  r.actorId, r.fingerprint, r.endpoint, r.method, r.baseRevision
]);
const identity = (r: Receipt) => digest(identityCanonical(r));
type DuplicateEntry = { txId: string; identity: string };
const DUPLICATE_ENTRY_KEYS = ["txId", "identity"];
const compareDuplicateEntries = (a: DuplicateEntry, b: DuplicateEntry) => {
  const idOrder = Buffer.compare(Buffer.from(a.txId, "utf8"), Buffer.from(b.txId, "utf8"));
  return idOrder || (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0);
};
const RECEIPT_KEYS = ["txId", "actorId", "fingerprint", "endpoint", "method", "baseRevision", "committedAt", "outcome"];
const hasExactKeys = (value: unknown, expected: readonly string[]): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === expected.length &&
    expected.every(key => Object.prototype.hasOwnProperty.call(value, key));
};

class ReceiptConflict extends Error {
  constructor() { super("conflict_review"); }
}
class ArchiveIntegrityError extends Error {}

function parseJsonRejectingDuplicateKeys(source: string): unknown {
  // JSON.parse validates the grammar first, but silently keeps the last duplicate key.
  const parsed = JSON.parse(source) as unknown;
  let offset = 0;
  const whitespace = () => {
    while (offset < source.length && /[\u0009\u000a\u000d\u0020]/.test(source[offset])) offset++;
  };
  const parseString = (): string => {
    const start = offset;
    if (source[offset] !== '"') throw new ArchiveIntegrityError("json_invalid_string");
    offset++;
    while (offset < source.length) {
      const char = source[offset++];
      if (char === '"') {
        return JSON.parse(source.slice(start, offset)) as string;
      }
      if (char === "\\") offset++;
    }
    throw new ArchiveIntegrityError("json_invalid_string");
  };
  const parseValue = (depth: number): void => {
    if (depth > 64) throw new ArchiveIntegrityError("json_nesting_too_deep");
    whitespace();
    const char = source[offset];
    if (char === "{") {
      offset++;
      whitespace();
      const keys = new Set<string>();
      if (source[offset] === "}") { offset++; return; }
      while (offset < source.length) {
        whitespace();
        const key = parseString();
        if (keys.has(key)) throw new ArchiveIntegrityError("duplicate_json_object_key");
        keys.add(key);
        whitespace();
        offset++; // The prior JSON.parse call guarantees this is a colon.
        parseValue(depth + 1);
        whitespace();
        if (source[offset] === "}") { offset++; return; }
        offset++; // The prior JSON.parse call guarantees this is a comma.
      }
      throw new ArchiveIntegrityError("json_invalid_object");
    }
    if (char === "[") {
      offset++;
      whitespace();
      if (source[offset] === "]") { offset++; return; }
      while (offset < source.length) {
        parseValue(depth + 1);
        whitespace();
        if (source[offset] === "]") { offset++; return; }
        offset++; // The prior JSON.parse call guarantees this is a comma.
      }
      throw new ArchiveIntegrityError("json_invalid_array");
    }
    if (char === '"') { parseString(); return; }
    while (offset < source.length && !/[\u0009\u000a\u000d\u0020,\]}]/.test(source[offset])) offset++;
  };
  parseValue(0);
  whitespace();
  return parsed;
}
type PositionedWriter = {
  write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
};
async function writeAll(handle: PositionedWriter, bytes: Buffer, position: number): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const remaining = bytes.length - offset;
    const result = await handle.write(bytes, offset, remaining, position + offset);
    if (!Number.isSafeInteger(result.bytesWritten) ||
        result.bytesWritten <= 0 || result.bytesWritten > remaining) {
      throw new ArchiveIntegrityError("filesystem_write_no_progress");
    }
    offset += result.bytesWritten;
  }
}
type ReadableFileHandle = Awaited<ReturnType<typeof open>>;
async function* readHandleChunks(handle: ReadableFileHandle, chunkBytes = 64 * 1024): AsyncGenerator<Buffer> {
  const buffer = Buffer.alloc(chunkBytes);
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) return;
    yield Buffer.from(buffer.subarray(0, bytesRead));
  }
}
async function openRegularFileNoFollow(file: string) {
  const before = await lstat(file);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new ArchiveIntegrityError("archive_path_not_regular_file");
  }
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new ArchiveIntegrityError("archive_path_not_regular_file");
    }
    throw error;
  }
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) {
      throw new ArchiveIntegrityError("archive_path_changed_during_open");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

class SyntheticReceiptArchive {
  private cache = new Map<string, { receipt: Receipt; bytes: number }>();
  private cacheSize = 0;
  private cacheManifestFingerprint?: string;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxSegmentBytes: number;
  private readonly maxSegmentRecords: number;
  private readonly maxDuplicateRunBytes: number;
  private readonly duplicateMergeFanIn: number;
  private duplicateStats = { maxBufferedBytes: 0, maxRetainedRunPaths: 0, maxMergeReaders: 0, runsCreated: 0, mergePasses: 0 };

  constructor(private readonly dir: string, private readonly options: ArchiveOptions = {}, private readonly nativeArchive?: NativeArchiveBackend) {
    this.maxEntries = options.cacheEntries ?? 64;
    this.maxBytes = options.cacheBytes ?? 64 * 1024;
    this.maxSegmentBytes = options.maxSegmentBytes ?? MAX_SEGMENT_BYTES;
    this.maxSegmentRecords = options.maxSegmentRecords ?? MAX_SEGMENT_RECORDS;
    this.maxDuplicateRunBytes = options.maxDuplicateRunBytes ?? DEFAULT_DUPLICATE_RUN_BYTES;
    this.duplicateMergeFanIn = options.duplicateMergeFanIn ?? 8;
    if (!Number.isSafeInteger(this.maxSegmentBytes) || this.maxSegmentBytes <= 0 ||
        !Number.isSafeInteger(this.maxSegmentRecords) || this.maxSegmentRecords <= 0) {
      throw new Error("archive_segment_limits_invalid");
    }
    if (!Number.isSafeInteger(this.maxDuplicateRunBytes) || this.maxDuplicateRunBytes < 256 ||
        !Number.isSafeInteger(this.duplicateMergeFanIn) || this.duplicateMergeFanIn < 2 || this.duplicateMergeFanIn > 8) {
      throw new Error("duplicate_validation_limits_invalid");
    }
  }

  private async serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private manifestPath() { return path.join(this.dir, "manifest.json"); }

  private async loadManifest(): Promise<Manifest> {
    let raw: string;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await openRegularFileNoFollow(this.manifestPath());
      const metadata = await handle.stat();
      if (metadata.size > MAX_MANIFEST_BYTES) throw new ArchiveIntegrityError("manifest_too_large");
      raw = await handle.readFile("utf8");
    } catch (error) {
      if (error instanceof ArchiveIntegrityError) throw error;
      throw new ArchiveIntegrityError("manifest_missing_or_unreadable");
    } finally {
      await handle?.close();
    }
    let parsed: unknown;
    try { parsed = parseJsonRejectingDuplicateKeys(raw); }
    catch (error) {
      if (error instanceof ArchiveIntegrityError) throw error;
      throw new ArchiveIntegrityError("manifest_invalid_json");
    }
    const isV2 = hasExactKeys(parsed, ["version", "generation", "segments"]) &&
      (parsed as Record<string, unknown>).version === 2;
    const isV3 = hasExactKeys(parsed, ["version", "generation", "segments", "baseSegmentCount"]) &&
      (parsed as Record<string, unknown>).version === 3;
    if (!isV2 && !isV3) throw new ArchiveIntegrityError("manifest_invalid_shape");
    const manifest = parsed as unknown as Manifest;
    if (!Number.isSafeInteger(manifest.generation) || manifest.generation < 0 ||
        !Array.isArray(manifest.segments) || manifest.segments.length > MAX_SEGMENT_REFERENCES ||
        (manifest.version === 3 && (!Number.isSafeInteger(manifest.baseSegmentCount) ||
          manifest.baseSegmentCount < 0 || manifest.baseSegmentCount > manifest.segments.length))) {
      throw new ArchiveIntegrityError("manifest_invalid_shape");
    }
    const names = new Set<string>();
    for (const candidate of manifest.segments as unknown[]) {
      if (!hasExactKeys(candidate, ["file", "sha256"])) {
        throw new ArchiveIntegrityError("manifest_invalid_segment_reference");
      }
      const ref = candidate as unknown as SegmentRef;
      if (typeof ref.file !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/.test(ref.file) ||
          path.basename(ref.file) !== ref.file ||
          typeof ref.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(ref.sha256) ||
          names.has(ref.file)) {
        throw new ArchiveIntegrityError("manifest_invalid_segment_reference");
      }
      names.add(ref.file);
    }
    return manifest;
  }

  // Chunked NDJSON parsing caps each in-memory record; archive-sized buffers are never constructed.
  private async *iterateSegment(ref: SegmentRef): AsyncGenerator<Receipt> {
    const file = path.join(this.dir, ref.file);
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await openRegularFileNoFollow(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ArchiveIntegrityError("referenced_segment_missing");
      }
      throw error;
    }
    const hash = createHash("sha256");
    let pending = Buffer.alloc(0);
    let segmentBytes = 0;
    let segmentRecords = 0;
    const parseRecord = (bytes: Buffer): Receipt => {
      if (bytes.length > MAX_RECEIPT_RECORD_BYTES) throw new ArchiveIntegrityError("segment_record_too_large");
      if (bytes.length === 0) throw new ArchiveIntegrityError("segment_invalid_record");
      let parsed: unknown;
      try { parsed = parseJsonRejectingDuplicateKeys(bytes.toString("utf8")); }
      catch (error) {
        if (error instanceof ArchiveIntegrityError) throw error;
        throw new ArchiveIntegrityError("segment_invalid_json");
      }
      if (!hasExactKeys(parsed, RECEIPT_KEYS)) {
        throw new ArchiveIntegrityError("segment_invalid_record");
      }
      const row = parsed as unknown as Receipt;
      if (typeof row.txId !== "string" || !row.txId ||
          typeof row.actorId !== "string" || !row.actorId ||
          typeof row.fingerprint !== "string" || !row.fingerprint ||
          typeof row.endpoint !== "string" || !row.endpoint ||
          typeof row.method !== "string" || !row.method ||
          !Number.isSafeInteger(row.baseRevision) || row.baseRevision < 0 ||
          typeof row.committedAt !== "string" ||
          !Number.isFinite(Date.parse(row.committedAt)) ||
          new Date(row.committedAt).toISOString() !== row.committedAt ||
          typeof row.outcome !== "string" || !row.outcome) {
        throw new ArchiveIntegrityError("segment_invalid_record");
      }
      segmentRecords++;
      if (segmentRecords > this.maxSegmentRecords) throw new ArchiveIntegrityError("segment_record_count_exceeded");
      return row;
    };
    try {
      for await (const chunk of readHandleChunks(handle)) {
        const bytes = chunk as Buffer;
        segmentBytes += bytes.length;
        if (segmentBytes > this.maxSegmentBytes) throw new ArchiveIntegrityError("segment_size_exceeded");
        hash.update(bytes);
        const data = pending.length ? Buffer.concat([pending, bytes]) : bytes;
        let start = 0;
        let newline = data.indexOf(0x0a, start);
        while (newline !== -1) {
          const rowBytes = data.subarray(start, newline);
          yield parseRecord(rowBytes);
          start = newline + 1;
          newline = data.indexOf(0x0a, start);
        }
        pending = Buffer.from(data.subarray(start));
        if (pending.length > MAX_RECEIPT_RECORD_BYTES) {
          throw new ArchiveIntegrityError("segment_record_too_large");
        }
      }
      if (pending.length !== 0) throw new ArchiveIntegrityError("segment_incomplete_trailing_record");
    } catch (error) {
      if (error instanceof ArchiveIntegrityError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ArchiveIntegrityError("referenced_segment_missing");
      }
      throw new ArchiveIntegrityError("segment_unreadable");
    } finally {
      await handle.close();
    }
    if (hash.digest("hex") !== ref.sha256) throw new ArchiveIntegrityError("segment_digest_mismatch");
  }

  private async findEarlier(txId: string, refs: SegmentRef[], priorCount: number, currentRef: SegmentRef, beforeIndex: number): Promise<Receipt | undefined> {
    for (let refIndex = 0; refIndex < priorCount; refIndex++) {
      for await (const row of this.iterateSegment(refs[refIndex])) {
        if (row.txId === txId) return row;
      }
    }
    let index = 0;
    for await (const row of this.iterateSegment(currentRef)) {
      if (index >= beforeIndex) break;
      if (row.txId === txId) return row;
      index++;
    }
    return undefined;
  }

  private async digestFile(file: string): Promise<string> {
    const handle = await openRegularFileNoFollow(file);
    const hash = createHash("sha256");
    try {
      for await (const chunk of readHandleChunks(handle)) hash.update(chunk);
      return hash.digest("hex");
    } finally {
      await handle.close();
    }
  }

  private async copySegment(sourceFile: string, destinationFile: string, expectedDigest: string): Promise<void> {
    const hash = createHash("sha256");
    const output = await open(destinationFile, "wx");
    let sourceHandle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      sourceHandle = await openRegularFileNoFollow(sourceFile);
      let firstChunk = true;
      let writePosition = 0;
      for await (const chunk of readHandleChunks(sourceHandle)) {
        hash.update(chunk);
        if (firstChunk && this.options.fault) {
          this.options.fault("diskFullDuringSegmentWrite");
          const partial = chunk.subarray(0, Math.max(1, Math.floor(chunk.length / 2)));
          await writeAll(output, partial, writePosition);
          this.options.fault("afterSegmentPartialWrite");
          await output.truncate(0);
          writePosition = 0;
          firstChunk = false;
        }
        await writeAll(output, chunk, writePosition);
        writePosition += chunk.length;
      }
      if (hash.digest("hex") !== expectedDigest) throw new ArchiveIntegrityError("backup_segment_digest_mismatch");
      this.options.fault?.("beforeSegmentFlush");
      await output.sync();
    } finally {
      await sourceHandle?.close();
      await output.close();
    }
  }

  duplicateValidationStats() { return { ...this.duplicateStats }; }

  private async *readDuplicateRun(file: string): AsyncGenerator<DuplicateEntry> {
    const handle = await openRegularFileNoFollow(file);
    let pending = Buffer.alloc(0);
    let previous: DuplicateEntry | undefined;
    const parse = (bytes: Buffer): DuplicateEntry => {
      if (!bytes.length || bytes.length > MAX_DUPLICATE_RUN_RECORD_BYTES) {
        throw new ArchiveIntegrityError("duplicate_run_record_invalid");
      }
      let parsed: unknown;
      try { parsed = parseJsonRejectingDuplicateKeys(bytes.toString("utf8")); }
      catch { throw new ArchiveIntegrityError("duplicate_run_json_invalid"); }
      if (!hasExactKeys(parsed, DUPLICATE_ENTRY_KEYS)) throw new ArchiveIntegrityError("duplicate_run_record_invalid");
      const entry = parsed as unknown as DuplicateEntry;
      if (typeof entry.txId !== "string" || !entry.txId || typeof entry.identity !== "string") {
        throw new ArchiveIntegrityError("duplicate_run_record_invalid");
      }
      let identityTuple: unknown;
      try { identityTuple = JSON.parse(entry.identity); }
      catch { throw new ArchiveIntegrityError("duplicate_run_identity_invalid"); }
      if (!Array.isArray(identityTuple) || identityTuple.length !== 5 ||
          identityTuple.some((value, index) => index === 4 ? !Number.isSafeInteger(value) : typeof value !== "string")) {
        throw new ArchiveIntegrityError("duplicate_run_identity_invalid");
      }
      if (previous && compareDuplicateEntries(previous, entry) > 0) {
        throw new ArchiveIntegrityError("duplicate_run_order_invalid");
      }
      previous = entry;
      return entry;
    };
    try {
      for await (const chunk of readHandleChunks(handle)) {
        const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let start = 0;
        let newline = data.indexOf(0x0a, start);
        while (newline !== -1) {
          yield parse(data.subarray(start, newline));
          start = newline + 1;
          newline = data.indexOf(0x0a, start);
        }
        pending = Buffer.from(data.subarray(start));
        if (pending.length > MAX_DUPLICATE_RUN_RECORD_BYTES) {
          throw new ArchiveIntegrityError("duplicate_run_record_invalid");
        }
      }
      if (pending.length) throw new ArchiveIntegrityError("duplicate_run_trailing_record");
    } finally { await handle.close(); }
  }

  private async writeDuplicateRun(file: string, entries: DuplicateEntry[]): Promise<void> {
    entries.sort(compareDuplicateEntries);
    const output = await open(file, "wx");
    let position = 0;
    try {
      for (const entry of entries) {
        const bytes = Buffer.from(JSON.stringify(entry) + "\n");
        if (bytes.length > MAX_DUPLICATE_RUN_RECORD_BYTES) {
          throw new ArchiveIntegrityError("duplicate_run_record_invalid");
        }
        await writeAll(output, bytes, position);
        position += bytes.length;
      }
      await output.sync();
      this.options.fault?.("afterDuplicateRunFlush");
    } finally { await output.close(); }
  }

  private async mergeDuplicateRuns(inputs: string[], outputFile: string): Promise<void> {
    if (inputs.length < 2 || inputs.length > this.duplicateMergeFanIn) {
      throw new ArchiveIntegrityError("duplicate_merge_fan_in_invalid");
    }
    const iterators = inputs.map(file => this.readDuplicateRun(file)[Symbol.asyncIterator]());
    const current: Array<DuplicateEntry | undefined> = new Array(inputs.length);
    const output = await open(outputFile, "wx");
    let position = 0;
    this.duplicateStats.maxMergeReaders = Math.max(this.duplicateStats.maxMergeReaders, inputs.length);
    try {
      for (let i = 0; i < iterators.length; i++) current[i] = (await iterators[i].next()).value;
      while (true) {
        let selected = -1;
        for (let i = 0; i < current.length; i++) {
          const candidate = current[i];
          if (candidate && (selected < 0 || compareDuplicateEntries(candidate, current[selected]!) < 0)) {
            selected = i;
          }
        }
        if (selected < 0) break;
        const bytes = Buffer.from(JSON.stringify(current[selected]!) + "\n");
        await writeAll(output, bytes, position);
        position += bytes.length;
        current[selected] = (await iterators[selected].next()).value;
      }
      this.options.fault?.("beforeDuplicateMergeFlush");
      await output.sync();
      this.options.fault?.("afterDuplicateMergeFlush");
      this.duplicateStats.mergePasses++;
    } finally {
      await output.close();
      await Promise.all(iterators.map(iterator => iterator.return?.(undefined)));
    }
  }

  private async validateUniqueTransactionIds(manifest: Manifest): Promise<void> {
    const scratchDir = await mkdtemp(path.join(os.tmpdir(), "re-duplicate-validation-"));
    const scratch = new Set<string>();
    const levels: string[][] = [];
    let chunk: DuplicateEntry[] = [];
    let chunkBytes = 0;
    const updatePathPeak = () => {
      const retained = [...levels].reduce((sum, level) => sum + level.length, 0);
      this.duplicateStats.maxRetainedRunPaths = Math.max(this.duplicateStats.maxRetainedRunPaths, retained);
    };
    const removeRuns = async (files: string[]) => {
      for (const file of files) {
        await rm(file, { force: true });
        scratch.delete(file);
      }
    };
    const mergeAndPromote = async (files: string[], level: number) => {
      if (level >= MAX_DUPLICATE_RUN_LEVELS) throw new ArchiveIntegrityError("duplicate_run_level_limit");
      let promoted = files[0];
      if (files.length > 1) {
        const output = path.join(scratchDir, `duplicate-run-${randomUUID()}.ndjson`);
        scratch.add(output);
        await this.mergeDuplicateRuns(files, output);
        await removeRuns(files);
        promoted = output;
      }
      const bucket = levels[level] ?? (levels[level] = []);
      bucket.push(promoted);
      updatePathPeak();
      if (bucket.length >= this.duplicateMergeFanIn) {
        const batch = bucket.splice(0, this.duplicateMergeFanIn);
        await mergeAndPromote(batch, level + 1);
      }
    };
    const flushChunk = async () => {
      if (!chunk.length) return;
      const output = path.join(scratchDir, `duplicate-run-${randomUUID()}.ndjson`);
      scratch.add(output);
      await this.writeDuplicateRun(output, chunk);
      this.duplicateStats.runsCreated++;
      await mergeAndPromote([output], 0);
      chunk = [];
      chunkBytes = 0;
    };
    try {
      for (const ref of manifest.segments) {
        for await (const row of this.iterateSegment(ref)) {
          const entry = { txId: row.txId, identity: identityCanonical(row) };
          const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
          const accounted = bytes * 2 + 64;
          if (chunk.length && chunkBytes + accounted > this.maxDuplicateRunBytes) {
            await flushChunk();
          }
          chunk.push(entry);
          chunkBytes += accounted;
          this.duplicateStats.maxBufferedBytes = Math.max(this.duplicateStats.maxBufferedBytes, chunkBytes);
          if (chunkBytes >= this.maxDuplicateRunBytes) await flushChunk();
        }
      }
      await flushChunk();

      let runs = levels.flat();
      while (runs.length > 1) {
        const next: string[] = [];
        for (let i = 0; i < runs.length; i += this.duplicateMergeFanIn) {
          const batch = runs.slice(i, i + this.duplicateMergeFanIn);
          if (batch.length === 1) { next.push(batch[0]); continue; }
          const output = path.join(scratchDir, `duplicate-run-${randomUUID()}.ndjson`);
          scratch.add(output);
          await this.mergeDuplicateRuns(batch, output);
          await removeRuns(batch);
          next.push(output);
        }
        runs = next;
        this.duplicateStats.maxRetainedRunPaths = Math.max(this.duplicateStats.maxRetainedRunPaths, runs.length);
      }
      if (runs.length) {
        let prior: DuplicateEntry | undefined;
        for await (const entry of this.readDuplicateRun(runs[0])) {
          if (prior && prior.txId === entry.txId) {
            if (prior.identity !== entry.identity) throw new ArchiveIntegrityError("duplicate_id_identity_conflict");
            throw new ArchiveIntegrityError("duplicate_id");
          }
          prior = entry;
        }
      }
    } finally {
      // Keep disposable sort runs outside the authoritative archive directory.
      // A hard process kill may leave an OS-temp orphan; it can never be referenced
      // by the archive manifest and is eligible for ordinary system temp cleanup.
      await rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Exact duplicate validation uses bounded sorted runs and bounded fan-in merging.
  // Scratch runs are disposable; the manifest and receipt segments remain authoritative.
  async verify(): Promise<Manifest> {
    if (this.nativeArchive) return this.nativeArchive.verify();
    const manifest = await this.loadManifest();
    await this.validateUniqueTransactionIds(manifest);
    return manifest;
  }

  private cachePut(receipt: Receipt) {
    // Cache owns an immutable snapshot; callers never receive its internal object.
    const stored = Object.freeze({ ...receipt });
    const bytes = Buffer.byteLength(canonical(stored));
    if (bytes > this.maxBytes || this.maxEntries <= 0) return;
    const old = this.cache.get(stored.txId);
    if (old) { this.cacheSize -= old.bytes; this.cache.delete(stored.txId); }
    this.cache.set(stored.txId, { receipt: stored, bytes });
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
    if (this.nativeArchive) {
      const found = await this.nativeArchive.lookup(txId);
      if (found && expected && identity(found) !== identity(expected)) throw new ReceiptConflict();
      return found ? { ...found } : undefined;
    }
    // Cache is only an optimization: it must never mask a missing or corrupt archive.
    const manifest = await this.verify();
    const manifestFingerprint = digest(JSON.stringify(manifest));
    if (this.cacheManifestFingerprint !== manifestFingerprint) {
      this.cache.clear();
      this.cacheSize = 0;
      this.cacheManifestFingerprint = manifestFingerprint;
    }
    const cached = this.cache.get(txId);
    if (cached) {
      this.cache.delete(txId);
      this.cache.set(txId, cached);
      if (expected && identity(cached.receipt) !== identity(expected)) throw new ReceiptConflict();
      return { ...cached.receipt };
    }
    for (const ref of manifest.segments) {
      let match: Receipt | undefined;
      // Drain the complete segment even after a match so its digest is checked at EOF.
      for await (const row of this.iterateSegment(ref)) {
        if (row.txId === txId) match = row;
      }
      if (!match) continue;
      if (expected && identity(match) !== identity(expected)) throw new ReceiptConflict();
      this.cachePut(match);
      return { ...match };
    }
    return undefined;
  }

  async append(receipt: Receipt): Promise<"committed" | "replayed"> {
    if (Buffer.byteLength(canonical(receipt)) > MAX_RECEIPT_RECORD_BYTES) {
      throw new ArchiveIntegrityError("receipt_record_too_large");
    }
    if (this.nativeArchive) return this.nativeArchive.append(receipt);
    return this.serial(() => withReceiptWriterLock(this.dir, async () => {
      const prior = await this.lookup(receipt.txId);
      if (prior) {
        if (identity(prior) !== identity(receipt)) throw new ReceiptConflict();
        return "replayed";
      }
      let manifest = await this.verify();
      let baseSegmentCount = manifest.version === 3 ? manifest.baseSegmentCount : 0;
      let deltaSegmentCount = manifest.segments.length - baseSegmentCount;
      if (deltaSegmentCount >= MAX_SEGMENTS_BEFORE_COMPACTION) {
        await this.compactUnlocked();
        manifest = await this.verify();
        baseSegmentCount = manifest.version === 3 ? manifest.baseSegmentCount : 0;
        deltaSegmentCount = manifest.segments.length - baseSegmentCount;
      }
      if (manifest.segments.length >= MAX_SEGMENT_REFERENCES) {
        throw new ArchiveIntegrityError("manifest_segment_reference_limit");
      }
      const segmentBytes = Buffer.from(JSON.stringify(receipt) + "\n");
      if (segmentBytes.length > this.maxSegmentBytes) throw new ArchiveIntegrityError("receipt_exceeds_segment_limit");
      const file = `segment-${String(manifest.generation + 1).padStart(8, "0")}-${randomUUID()}.ndjson`;
      const temp = path.join(this.dir, `.${file}.tmp`);
      const finalPath = path.join(this.dir, file);
      await this.writeAndFlush(temp, segmentBytes, "segment");
      this.options.fault?.("beforeSegmentRename");
      await rename(temp, finalPath);
      this.options.fault?.("afterSegmentRename");
      this.options.fault?.("beforeSegmentDirectorySync");
      await this.syncDirectory();
      this.options.fault?.("afterSegmentDirectorySync");
      const next: Manifest = {
        version: 3,
        generation: manifest.generation + 1,
        segments: [...manifest.segments, { file, sha256: digest(segmentBytes) }],
        baseSegmentCount
      };
      await this.publishManifest(next);
      this.cacheManifestFingerprint = digest(JSON.stringify(next));
      this.cachePut(receipt);
      if (next.segments.length - next.baseSegmentCount >= MAX_SEGMENTS_BEFORE_COMPACTION) {
        await this.compactUnlocked();
      }
      return "committed";
    }));
  }

  async exportBackupWithCapability(destination: object): Promise<void> {
    if (!this.nativeArchive) throw new ArchiveIntegrityError("native_archive_backend_required");
    await this.nativeArchive.exportBackup(destination);
  }

  async restoreBackupWithCapability(source: object): Promise<void> {
    if (!this.nativeArchive) throw new ArchiveIntegrityError("native_archive_backend_required");
    await this.nativeArchive.restoreBackup(source);
  }

  async closeNativeArchive(): Promise<void> {
    if (!this.nativeArchive) throw new ArchiveIntegrityError("native_archive_backend_required");
    await this.nativeArchive.close();
  }

  async exportBackupPinned(destination: { path: string }): Promise<void> {
    if (!isPinnedDirectoryCapability(destination)) {
      throw new ArchiveIntegrityError("backup_destination_capability_required");
    }
    return this.exportBackup(destination.path);
  }

  async restoreBackupPinned(source: { path: string }): Promise<void> {
    if (!isPinnedDirectoryCapability(source)) {
      throw new ArchiveIntegrityError("backup_source_capability_required");
    }
    return this.restoreBackup(source.path);
  }

  async exportBackup(destination: string): Promise<void> {
    if (this.nativeArchive) throw new ArchiveIntegrityError("native_archive_requires_capability_destination");
    const manifest = await this.verify();
    await mkdir(destination, { recursive: true });
    const destinationManifest = path.join(destination, "manifest.json");
    try {
      await lstat(destinationManifest);
      throw new ArchiveIntegrityError("backup_destination_already_published");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const backupId = randomUUID();
    const backupSegments: SegmentRef[] = [];
    for (let i = 0; i < manifest.segments.length; i++) {
      const ref = manifest.segments[i];
      const file = `backup-${backupId}-${String(i).padStart(8, "0")}.ndjson`;
      const temp = path.join(destination, `.backup-${backupId}-${String(i).padStart(8, "0")}.tmp`);
      try {
        await this.copySegment(path.join(this.dir, ref.file), temp, ref.sha256);
        this.options.fault?.("beforeBackupSegmentRename");
        await rename(temp, path.join(destination, file));
        this.options.fault?.("afterBackupSegmentRename");
        backupSegments.push({ file, sha256: ref.sha256 });
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    }

    const directory = await open(destination, "r");
    try {
      this.options.fault?.("beforeBackupSegmentsDirectorySync");
      await directory.sync();
      this.options.fault?.("afterBackupSegmentsDirectorySync");
    } finally { await directory.close(); }

    const backupManifest: Manifest = manifest.version === 3
      ? { ...manifest, segments: backupSegments }
      : { ...manifest, segments: backupSegments };
    const manifestBytes = Buffer.from(JSON.stringify(backupManifest));
    if (manifestBytes.length > MAX_MANIFEST_BYTES) throw new ArchiveIntegrityError("manifest_too_large");
    const tempManifest = path.join(destination, `.manifest-${backupId}.tmp`);
    try {
      await this.writeAndFlush(tempManifest, manifestBytes, "manifest");
      this.options.fault?.("beforeBackupManifestRename");
      await rename(tempManifest, destinationManifest);
      this.options.fault?.("afterBackupManifestRename");
      const manifestDirectory = await open(destination, "r");
      try {
        this.options.fault?.("beforeBackupManifestDirectorySync");
        await manifestDirectory.sync();
        this.options.fault?.("afterBackupManifestDirectorySync");
      } finally { await manifestDirectory.close(); }
      const reread = await readFile(destinationManifest);
      if (!reread.equals(manifestBytes)) throw new ArchiveIntegrityError("backup_manifest_readback_mismatch");
    } catch (error) {
      await rm(tempManifest, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async restoreBackup(source: string): Promise<void> {
    if (this.nativeArchive) throw new ArchiveIntegrityError("native_archive_requires_capability_source");
    await this.serial(() => withReceiptWriterLock(this.dir, async () => {
      const sourceArchive = new SyntheticReceiptArchive(source);
      const backupManifest = await sourceArchive.verify();
      let current: Manifest | undefined;
      try { current = await this.verify(); }
      catch (error) {
        if (!(error instanceof ArchiveIntegrityError)) throw error;
        // A missing target manifest may be a first restore interrupted before publication.
        // Permit only this writer's lock, known restore staging files, and exact backup segments.
        let names: string[];
        try { names = await readdir(this.dir); }
        catch { throw error; }
        for (const name of names) {
          if (name === ".keep" || name === ".receipt-writer.lock") continue;
          const candidate = path.join(this.dir, name);
          if (/^\.restore-[0-9a-f-]{36}\.tmp$/.test(name)) {
            const metadata = await lstat(candidate);
            if (!metadata.isFile() || metadata.isSymbolicLink()) throw error;
            await rm(candidate, { force: true });
            continue;
          }
          const expected = backupManifest.segments.find(ref => ref.file === name);
          if (!expected) throw error;
          const actualDigest = await this.digestFile(candidate);
          if (actualDigest !== expected.sha256) {
            throw new ArchiveIntegrityError("restore_segment_name_collision");
          }
        }
      }
      if (current && backupManifest.generation < current.generation) {
        throw new ArchiveIntegrityError("stale_backup_restore_rejected");
      }
      if (current && backupManifest.generation === current.generation &&
          digest(JSON.stringify(backupManifest)) !== digest(JSON.stringify(current))) {
        throw new ArchiveIntegrityError("same_generation_backup_conflict");
      }
      for (const ref of backupManifest.segments) {
        const sourceFile = path.join(source, ref.file);
        const destination = path.join(this.dir, ref.file);
        try {
          const existingDigest = await this.digestFile(destination);
          if (existingDigest !== ref.sha256) throw new ArchiveIntegrityError("restore_segment_name_collision");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          // Never copy into the authoritative segment name. A crash during copy
          // leaves only an unreferenced temporary file; a retry uses a fresh temp.
          const temp = path.join(this.dir, `.restore-${randomUUID()}.tmp`);
          await this.copySegment(sourceFile, temp, ref.sha256);
          const copiedDigest = await this.digestFile(temp);
          if (copiedDigest !== ref.sha256) throw new ArchiveIntegrityError("restore_segment_digest_mismatch");
          await rename(temp, destination);
          this.options.fault?.("afterRestoreSegmentRename");
          this.options.fault?.("beforeRestoreSegmentDirectorySync");
          await this.syncDirectory();
          this.options.fault?.("afterRestoreSegmentDirectorySync");
        }
      }
      // Manifest publication is last: every referenced segment is complete,
      // flushed, renamed into place, and its directory entry has been synced.
      await this.publishManifest(backupManifest);
      this.cache.clear();
      this.cacheSize = 0;
      await this.verify();
    }));
  }

  async compact(): Promise<void> {
    if (this.nativeArchive) { await this.nativeArchive.compact(); return; }
    await this.serial(() => withReceiptWriterLock(this.dir, () => this.compactUnlocked()));
  }

  private async compactUnlocked(): Promise<void> {
    const manifest = await this.verify();
    const runId = randomUUID();
    const staged: SegmentRef[] = [];
    let output: Awaited<ReturnType<typeof open>> | undefined;
    let temp: string | undefined;
    let file: string | undefined;
    let hash: ReturnType<typeof createHash> | undefined;
    let segmentBytes = 0;
    let segmentRecords = 0;
    let firstRecord = true;
    let published = false;

    const openSegment = async () => {
      if (staged.length >= MAX_SEGMENT_REFERENCES) {
        throw new ArchiveIntegrityError("manifest_segment_reference_limit");
      }
      const index = staged.length;
      file = `compact-${String(manifest.generation + 1).padStart(8, "0")}-${runId}-${String(index).padStart(8, "0")}.ndjson`;
      temp = path.join(this.dir, `.${file}.tmp`);
      output = await open(temp, "wx");
      hash = createHash("sha256");
      segmentBytes = 0;
      segmentRecords = 0;
    };

    const finishSegment = async () => {
      if (!output || !temp || !file || !hash || segmentRecords === 0) return;
      this.options.fault?.("beforeSegmentFlush");
      await output.sync();
      await output.close();
      output = undefined;
      const ref = { file, sha256: hash.digest("hex") };
      this.options.fault?.("beforeSegmentRename");
      await rename(temp, path.join(this.dir, file));
      staged.push(ref);
      temp = undefined;
      file = undefined;
      hash = undefined;
      this.options.fault?.("afterSegmentRename");
    };

    try {
      for (const ref of manifest.segments) {
        for await (const row of this.iterateSegment(ref)) {
          const bytes = Buffer.from(JSON.stringify(row) + "\n");
          if (bytes.length > this.maxSegmentBytes) {
            throw new ArchiveIntegrityError("compacted_record_exceeds_segment_limit");
          }
          if (output && (segmentRecords >= this.maxSegmentRecords ||
              segmentBytes + bytes.length > this.maxSegmentBytes)) {
            await finishSegment();
          }
          if (!output) await openSegment();

          if (firstRecord && this.options.fault) {
            this.options.fault("diskFullDuringSegmentWrite");
            const partial = bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2)));
            await writeAll(output!, partial, segmentBytes);
            this.options.fault("afterSegmentPartialWrite");
            await output!.truncate(0);
            segmentBytes = 0;
            hash = createHash("sha256");
            firstRecord = false;
          }
          await writeAll(output!, bytes, segmentBytes);
          hash!.update(bytes);
          segmentBytes += bytes.length;
          segmentRecords++;
        }
      }
      await finishSegment();
      this.options.fault?.("beforeSegmentDirectorySync");
      if (staged.length) await this.syncDirectory();
      this.options.fault?.("afterSegmentDirectorySync");

      const next: Manifest = {
        version: 3,
        generation: manifest.generation + 1,
        segments: staged,
        baseSegmentCount: staged.length
      };
      await this.publishManifest(next, () => { published = true; });
      this.cache.clear();
      this.cacheSize = 0;
      this.cacheManifestFingerprint = digest(JSON.stringify(next));
      // Old files intentionally retained: garbage collection is a separate safe phase.
    } catch (error) {
      if (output) await output.close().catch(() => undefined);
      if (temp) await rm(temp, { force: true }).catch(() => undefined);
      if (!published) {
        for (const ref of staged) await rm(path.join(this.dir, ref.file), { force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  private async writeAndFlush(file: string, bytes: Buffer, kind: "segment" | "manifest") {
    if (kind === "manifest" && bytes.length > MAX_MANIFEST_BYTES) {
      throw new ArchiveIntegrityError("manifest_too_large");
    }
    const handle = await open(file, "wx");
    try {
      if (kind === "segment" && this.options.fault) {
        this.options.fault("diskFullDuringSegmentWrite");
        await writeAll(handle, bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))), 0);
        this.options.fault("afterSegmentPartialWrite");
      } else if (kind === "manifest" && this.options.fault) {
        await writeAll(handle, bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))), 0);
        this.options.fault("afterManifestPartialWrite");
      }
      await handle.truncate(0);
      await writeAll(handle, bytes, 0);
      this.options.fault?.(kind === "segment" ? "beforeSegmentFlush" : "beforeManifestFlush");
      await handle.sync();
    } finally { await handle.close(); }
  }

  private async syncDirectory() {
    const handle = await open(this.dir, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  }

  private async publishManifest(manifest: Manifest, onPublished?: () => void) {
    const bytes = Buffer.from(JSON.stringify(manifest));
    if (bytes.length > MAX_MANIFEST_BYTES) throw new ArchiveIntegrityError("manifest_too_large");
    const temp = path.join(this.dir, `.manifest-${randomUUID()}.tmp`);
    await this.writeAndFlush(temp, bytes, "manifest");
    this.options.fault?.("beforeManifestRename");
    await rename(temp, this.manifestPath());
    onPublished?.();
    this.options.fault?.("afterManifestRename");
    this.options.fault?.("beforeManifestDirectorySync");
    await this.syncDirectory();
    this.options.fault?.("afterManifestDirectorySync");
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
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ version: 2, generation: 0, segments: [] }));
  return { dir, archive, close: () => rm(dir, { recursive: true, force: true }) };
}

async function pinnedFixture(options: ArchiveOptions = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-pinned-"));
  const pinned = await openTrustedDirectoryChain(dir);
  const archive = new SyntheticReceiptArchive(pinned.path, options);
  await writeFile(path.join(pinned.path, "manifest.json"), JSON.stringify({ version: 2, generation: 0, segments: [] }));
  return {
    dir,
    pinned,
    archive,
    close: async () => {
      await pinned.close();
      await rm(dir, { recursive: true, force: true });
    }
  };
}


const nativeAddonPath = process.env.NATIVE_DIRFD_ADDON;
if (nativeAddonPath) {
  test("NATIVE-ARCHIVE-FACADE-01: SyntheticReceiptArchive delegates append, verify, backup, restore and compaction to opaque native capabilities", async () => {
    const native = require(nativeAddonPath);
    const NativeReceiptArchive = require("./helpers/nativeReceiptArchive.cjs").NativeReceiptArchive;
    const dir = await mkdtemp(path.join(os.tmpdir(), "re-native-facade-"));
    const backupDir = await mkdtemp(path.join(os.tmpdir(), "re-native-facade-backup-"));
    const restoreDir = await mkdtemp(path.join(os.tmpdir(), "re-native-facade-restore-"));
    let backend: any, backup: any, restoreBackend: any;
    try {
      await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ version: 2, generation: 0, segments: [] }));
      backend = await NativeReceiptArchive.open(native, dir);
      const archive = new SyntheticReceiptArchive(dir, {}, backend as NativeArchiveBackend);
      assert.equal(await archive.append(makeReceipt("facade-native-1")), "committed");
      assert.equal((await archive.lookup("facade-native-1"))?.txId, "facade-native-1");
      assert.equal((await archive.verify()).generation, 1);
      await archive.compact();
      assert.equal((await archive.verify()).segments.length, 1);

      backup = await NativeReceiptArchive.open(native, backupDir);
      await archive.exportBackupWithCapability(backup.root);
      assert.equal((await backup.verify()).generation, 2);

      await writeFile(path.join(restoreDir, "manifest.json"), JSON.stringify({ version: 2, generation: 0, segments: [] }));
      restoreBackend = await NativeReceiptArchive.open(native, restoreDir);
      const restoreFacade = new SyntheticReceiptArchive(restoreDir, {}, restoreBackend as NativeArchiveBackend);
      await restoreFacade.restoreBackupWithCapability(backup.root);
      assert.equal((await restoreFacade.verify()).generation, 2);
      assert.equal((await restoreFacade.lookup("facade-native-1"))?.txId, "facade-native-1");
      await restoreFacade.closeNativeArchive();
    } finally {
      if (restoreBackend) { try { await restoreBackend.close(); } catch {} }
      if (backup) { try { await backup.close(); } catch {} }
      if (backend) { try { await backend.close(); } catch {} }
      await rm(dir, { recursive: true, force: true });
      await rm(backupDir, { recursive: true, force: true });
      await rm(restoreDir, { recursive: true, force: true });
    }
  });

}

if (nativeAddonPath) {
  test("NATIVE-ARCHIVE-PARITY-01: native and legacy facades agree on append, replay, conflict, compaction, backup and restore", async () => {
    const native = require(nativeAddonPath);
    const NativeReceiptArchive = require("./helpers/nativeReceiptArchive.cjs").NativeReceiptArchive;
    const nativeDir = await mkdtemp(path.join(os.tmpdir(), "re-native-parity-"));
    const legacyDir = await mkdtemp(path.join(os.tmpdir(), "re-legacy-parity-"));
    const nativeBackupDir = await mkdtemp(path.join(os.tmpdir(), "re-native-parity-backup-"));
    const legacyBackupDir = await mkdtemp(path.join(os.tmpdir(), "re-legacy-parity-backup-"));
    const nativeRestoreDir = await mkdtemp(path.join(os.tmpdir(), "re-native-parity-restore-"));
    const legacyRestoreDir = await mkdtemp(path.join(os.tmpdir(), "re-legacy-parity-restore-"));
    const empty = JSON.stringify({ version: 2, generation: 0, segments: [] });
    for (const dir of [nativeDir, legacyDir, nativeRestoreDir, legacyRestoreDir]) {
      await writeFile(path.join(dir, "manifest.json"), empty);
    }
    let nativeBackend: any, nativeBackup: any, nativeRestoreBackend: any;
    try {
      nativeBackend = await NativeReceiptArchive.open(native, nativeDir);
      const nativeFacade = new SyntheticReceiptArchive(nativeDir, {}, nativeBackend as NativeArchiveBackend);
      const legacyFacade = new SyntheticReceiptArchive(legacyDir);
      const receipts = Array.from({ length: 6 }, (_, index) => makeReceipt("native-legacy-parity-" + index));

      for (const receipt of receipts) {
        assert.equal(await nativeFacade.append(receipt), await legacyFacade.append(receipt));
        assert.deepEqual(await nativeFacade.lookup(receipt.txId), await legacyFacade.lookup(receipt.txId));
      }
      assert.equal(await nativeFacade.append(receipts[0]), await legacyFacade.append(receipts[0]), "replay outcome matches");
      const conflict = { ...receipts[0], actorId: "parity-conflicting-actor" };
      await assert.rejects(nativeFacade.append(conflict), /conflict_review/);
      await assert.rejects(legacyFacade.append(conflict), /conflict_review/);
      assert.deepEqual(await nativeFacade.lookup("parity-missing-id"), await legacyFacade.lookup("parity-missing-id"));
      await assert.rejects(() => nativeFacade.lookup(receipts[0].txId, conflict), /conflict_review/);
      await assert.rejects(() => legacyFacade.lookup(receipts[0].txId, conflict), /conflict_review/);

      await nativeFacade.compact();
      await legacyFacade.compact();
      const nativeManifest = await nativeFacade.verify();
      const legacyManifest = await legacyFacade.verify();
      assert.equal(nativeManifest.generation, legacyManifest.generation);
      assert.equal(nativeManifest.segments.length, legacyManifest.segments.length);
      assert.equal((nativeManifest.version === 3 ? nativeManifest.baseSegmentCount : 0), (legacyManifest.version === 3 ? legacyManifest.baseSegmentCount : 0));
      for (const receipt of receipts) {
        assert.deepEqual(await nativeFacade.lookup(receipt.txId), await legacyFacade.lookup(receipt.txId));
      }

      const postCompact = makeReceipt("native-legacy-parity-post-compact");
      receipts.push(postCompact);
      assert.equal(await nativeFacade.append(postCompact), await legacyFacade.append(postCompact));
      const nativeDelta = await nativeFacade.verify();
      const legacyDelta = await legacyFacade.verify();
      assert.equal(nativeDelta.generation, legacyDelta.generation);
      assert.equal((nativeDelta.version === 3 ? nativeDelta.baseSegmentCount : 0), (legacyDelta.version === 3 ? legacyDelta.baseSegmentCount : 0));
      await nativeFacade.compact();
      await legacyFacade.compact();
      const nativeSecondCompact = await nativeFacade.verify();
      const legacySecondCompact = await legacyFacade.verify();
      assert.equal(nativeSecondCompact.generation, legacySecondCompact.generation);
      assert.equal(nativeSecondCompact.segments.length, legacySecondCompact.segments.length);
      assert.equal((nativeSecondCompact.version === 3 ? nativeSecondCompact.baseSegmentCount : 0), (legacySecondCompact.version === 3 ? legacySecondCompact.baseSegmentCount : 0));

      nativeBackup = await NativeReceiptArchive.open(native, nativeBackupDir);
      await nativeFacade.exportBackupWithCapability(nativeBackup.root);
      await legacyFacade.exportBackup(legacyBackupDir);
      await assert.rejects(() => nativeFacade.exportBackupWithCapability(nativeBackup.root), /backup_destination_already_published/);
      await assert.rejects(() => legacyFacade.exportBackup(legacyBackupDir), /backup_destination_already_published/);

      nativeRestoreBackend = await NativeReceiptArchive.open(native, nativeRestoreDir);
      const nativeRestoreFacade = new SyntheticReceiptArchive(
        nativeRestoreDir, {}, nativeRestoreBackend as NativeArchiveBackend
      );
      const legacyRestoreFacade = new SyntheticReceiptArchive(legacyRestoreDir);
      await nativeRestoreFacade.restoreBackupWithCapability(nativeBackup.root);
      await legacyRestoreFacade.restoreBackup(legacyBackupDir);
      const nativeRestored = await nativeRestoreFacade.verify();
      const legacyRestored = await legacyRestoreFacade.verify();
      assert.equal(nativeRestored.generation, legacyRestored.generation);
      assert.equal(nativeRestored.segments.length, legacyRestored.segments.length);
      assert.equal((nativeRestored.version === 3 ? nativeRestored.baseSegmentCount : 0), (legacyRestored.version === 3 ? legacyRestored.baseSegmentCount : 0));
      for (const receipt of receipts) {
        assert.deepEqual(await nativeRestoreFacade.lookup(receipt.txId), await legacyRestoreFacade.lookup(receipt.txId));
      }
      const afterRestore = makeReceipt("native-legacy-parity-after-restore");
      assert.equal(await nativeRestoreFacade.append(afterRestore), await legacyRestoreFacade.append(afterRestore));
      await assert.rejects(() => nativeRestoreFacade.restoreBackupWithCapability(nativeBackup.root), /stale_backup_restore_rejected/);
      await assert.rejects(() => legacyRestoreFacade.restoreBackup(legacyBackupDir), /stale_backup_restore_rejected/);
      assert.equal((await nativeRestoreFacade.verify()).generation, (await legacyRestoreFacade.verify()).generation);
      await nativeRestoreFacade.closeNativeArchive();
    } finally {
      if (nativeRestoreBackend) { try { await nativeRestoreBackend.close(); } catch {} }
      if (nativeBackup) { try { await nativeBackup.close(); } catch {} }
      if (nativeBackend) { try { await nativeBackend.close(); } catch {} }
      for (const dir of [nativeDir, legacyDir, nativeBackupDir, legacyBackupDir, nativeRestoreDir, legacyRestoreDir]) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });
}


test("ARCHIVE-PATH-01: archive append follows a substituted ancestor despite pinning only the final directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-archive-ancestor-race-"));
  const trustedParent = path.join(root, "trusted-parent");
  const displacedParent = path.join(root, "trusted-parent-displaced");
  const attackerParent = path.join(root, "attacker-parent");
  const archiveDir = path.join(trustedParent, "archive");
  const attackerArchive = path.join(attackerParent, "archive");
  try {
    await mkdir(archiveDir, { recursive: true });
    await mkdir(attackerArchive, { recursive: true });
    await writeFile(path.join(archiveDir, "manifest.json"), JSON.stringify({
      version: 2, generation: 0, segments: []
    }));
    await writeFile(path.join(attackerArchive, "manifest.json"), JSON.stringify({
      version: 2, generation: 0, segments: []
    }));

    // Construct the archive while its parent is the original directory.
    const archive = new SyntheticReceiptArchive(archiveDir);
    // Replace only an ancestor. The final archive component is still a real
    // directory, so lstat/open(O_NOFOLLOW on the final component)/fstat agree.
    await rename(trustedParent, displacedParent);
    await symlink(attackerParent, trustedParent, "dir");

    // The lock helper pins the resolved final directory, but that resolution
    // has already traversed the substituted ancestor. Archive I/O still uses
    // this.dir paths, so the append is redirected into attackerArchive.
    await archive.append(makeReceipt("ancestor-redirected-write"));
    const attackerManifest = JSON.parse(await readFile(path.join(attackerArchive, "manifest.json"), "utf8")) as Manifest;
    const originalManifest = JSON.parse(await readFile(path.join(displacedParent, "archive", "manifest.json"), "utf8")) as Manifest;
    assert.equal(attackerManifest.generation, 1);
    assert.equal(originalManifest.generation, 0);
    assert.deepEqual(await archive.lookup("ancestor-redirected-write"), makeReceipt("ancestor-redirected-write"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restore interrupted during a partial segment copy leaves no authoritative partial filename and retries cleanly", async () => {
  const source = await fixture();
  const target = await fixture({
    fault: point => {
      if (point === "afterSegmentPartialWrite") throw new Error("restore_partial_copy_crash");
    }
  });
  try {
    await source.archive.append(makeReceipt("restore-partial-1"));
    await source.archive.exportBackup(path.join(source.dir, "backup"));
    const backupDir = path.join(source.dir, "backup");
    await assert.rejects(
      target.archive.restoreBackup(backupDir),
      /restore_partial_copy_crash/
    );
    const sourceManifest = JSON.parse(await readFile(path.join(backupDir, "manifest.json"), "utf8")) as Manifest;
    const finalSegment = path.join(target.dir, sourceManifest.segments[0].file);
    await assert.rejects(access(finalSegment), { code: "ENOENT" });
    const unchanged = JSON.parse(await readFile(path.join(target.dir, "manifest.json"), "utf8")) as Manifest;
    assert.equal(unchanged.generation, 0);
    assert.equal(unchanged.segments.length, 0);

    const restarted = new SyntheticReceiptArchive(target.dir);
    await restarted.restoreBackup(backupDir);
    assert.deepEqual(await restarted.lookup("restore-partial-1"), makeReceipt("restore-partial-1"));
    const verified = await restarted.verify();
    assert.equal(verified.generation, sourceManifest.generation);
    assert.equal(verified.segments.length, sourceManifest.segments.length);
  } finally {
    await source.close();
    await target.close();
  }
});

test("a separate archive instance invalidates cached receipts after restore changes the manifest", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-cache-peer-"));
  try {
    await target.archive.append(makeReceipt("restore-cache-old-only"));
    const staleView = new SyntheticReceiptArchive(target.dir);
    assert.deepEqual(await staleView.lookup("restore-cache-old-only"), makeReceipt("restore-cache-old-only"));

    await source.archive.append(makeReceipt("restore-cache-new-1"));
    await source.archive.append(makeReceipt("restore-cache-new-2"));
    await source.archive.exportBackup(backup);
    await target.archive.restoreBackup(backup);

    assert.equal(await staleView.lookup("restore-cache-old-only"), undefined);
    assert.deepEqual(await staleView.lookup("restore-cache-new-1"), makeReceipt("restore-cache-new-1"));
  } finally {
    await source.close(); await target.close(); await rm(backup, { recursive: true, force: true });
  }
});

test("same-instance cache is invalidated when restore manifest rename succeeds but acknowledgement is lost", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-cache-ambiguous-"));
  let injected = false;
  try {
    await target.archive.append(makeReceipt("restore-cache-ambiguous-old"));
    await source.archive.append(makeReceipt("restore-cache-ambiguous-new-1"));
    await source.archive.append(makeReceipt("restore-cache-ambiguous-new-2"));
    await source.archive.exportBackup(backup);
    const failing = new SyntheticReceiptArchive(target.dir, {
      fault: point => {
        if (point === "afterManifestRename" && !injected) {
          injected = true;
          throw new Error("restore_cache_manifest_ack_lost");
        }
      }
    });
    assert.deepEqual(await failing.lookup("restore-cache-ambiguous-old"), makeReceipt("restore-cache-ambiguous-old"));
    await assert.rejects(failing.restoreBackup(backup), /restore_cache_manifest_ack_lost/);
    assert.equal(await failing.lookup("restore-cache-ambiguous-old"), undefined);
    assert.deepEqual(await failing.lookup("restore-cache-ambiguous-new-1"), makeReceipt("restore-cache-ambiguous-new-1"));
  } finally {
    await source.close(); await target.close(); await rm(backup, { recursive: true, force: true });
  }
});

test("first restore retry recovers from an orphan segment when the target had no manifest", async () => {
  const source = await fixture();
  const targetDir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-no-manifest-"));
  const backupDir = path.join(source.dir, "backup");
  let injected = false;
  try {
    await source.archive.append(makeReceipt("restore-no-manifest-1"));
    await source.archive.append(makeReceipt("restore-no-manifest-2"));
    await source.archive.exportBackup(backupDir);
    const interrupted = new SyntheticReceiptArchive(targetDir, {
      fault: point => {
        if (point === "afterRestoreSegmentRename" && !injected) {
          injected = true;
          throw new Error("first_restore_segment_renamed");
        }
      }
    });
    await assert.rejects(interrupted.restoreBackup(backupDir), /first_restore_segment_renamed/);
    await assert.rejects(access(path.join(targetDir, "manifest.json")), { code: "ENOENT" });

    // The writer lock and the already-renamed, digest-matching backup segment are
    // legitimate interrupted-restore artifacts; retry must finish publication.
    const restarted = new SyntheticReceiptArchive(targetDir);
    await restarted.restoreBackup(backupDir);
    assert.equal((await restarted.verify()).generation, 2);
    assert.deepEqual(await restarted.lookup("restore-no-manifest-1"), makeReceipt("restore-no-manifest-1"));
    assert.deepEqual(await restarted.lookup("restore-no-manifest-2"), makeReceipt("restore-no-manifest-2"));
  } finally {
    await source.close();
    await rm(targetDir, { recursive: true, force: true });
  }
});

test("first restore retry removes a partial staging file when the target has no manifest", async () => {
  const source = await fixture();
  const targetDir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-no-manifest-partial-"));
  const backupDir = path.join(source.dir, "backup");
  let injected = false;
  try {
    await source.archive.append(makeReceipt("restore-no-manifest-partial-1"));
    await source.archive.exportBackup(backupDir);
    const interrupted = new SyntheticReceiptArchive(targetDir, {
      fault: point => {
        if (point === "afterSegmentPartialWrite" && !injected) {
          injected = true;
          throw new Error("first_restore_partial_copy");
        }
      }
    });
    await assert.rejects(interrupted.restoreBackup(backupDir), /first_restore_partial_copy/);
    const stagedBeforeRetry = (await readdir(targetDir)).filter(name => /^\.restore-[0-9a-f-]{36}\.tmp$/.test(name));
    assert.equal(stagedBeforeRetry.length, 1);
    await assert.rejects(access(path.join(targetDir, "manifest.json")), { code: "ENOENT" });

    const restarted = new SyntheticReceiptArchive(targetDir);
    await restarted.restoreBackup(backupDir);
    assert.equal((await restarted.verify()).generation, 1);
    assert.deepEqual(await restarted.lookup("restore-no-manifest-partial-1"), makeReceipt("restore-no-manifest-partial-1"));
    const stagedAfterRetry = (await readdir(targetDir)).filter(name => /^\.restore-[0-9a-f-]{36}\.tmp$/.test(name));
    assert.equal(stagedAfterRetry.length, 0);
  } finally {
    await source.close();
    await rm(targetDir, { recursive: true, force: true });
  }
});

test("restore interrupted after segment rename keeps manifest authoritative and retry is idempotent", async () => {
  const source = await fixture();
  const target = await fixture({
    fault: point => {
      if (point === "afterRestoreSegmentRename") throw new Error("restore_after_segment_rename_crash");
    }
  });
  try {
    await source.archive.append(makeReceipt("restore-renamed-1"));
    const backupDir = path.join(source.dir, "backup");
    await source.archive.exportBackup(backupDir);
    await assert.rejects(target.archive.restoreBackup(backupDir), /restore_after_segment_rename_crash/);

    const backupManifest = JSON.parse(await readFile(path.join(backupDir, "manifest.json"), "utf8")) as Manifest;
    const targetManifest = JSON.parse(await readFile(path.join(target.dir, "manifest.json"), "utf8")) as Manifest;
    assert.equal(targetManifest.generation, 0);
    assert.equal(targetManifest.segments.length, 0);
    assert.equal(await new SyntheticReceiptArchive(target.dir).lookup("restore-renamed-1"), undefined);
    const orphanPath = path.join(target.dir, backupManifest.segments[0].file);
    const orphanBytes = await readFile(orphanPath);
    assert.equal(digest(orphanBytes), backupManifest.segments[0].sha256);
    const restarted = new SyntheticReceiptArchive(target.dir);
    await restarted.restoreBackup(backupDir);
    assert.deepEqual(await restarted.lookup("restore-renamed-1"), makeReceipt("restore-renamed-1"));
  } finally {
    await source.close();
    await target.close();
  }
});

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
    await writeFile(path.join(f.dir, manifest.segments[0].file), JSON.stringify(makeReceipt("corrupt-1", { outcome: "tampered" })) + "\n");
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_digest_mismatch/);
  } finally { await f.close(); }
});

test("duplicate manifest object keys are rejected, including escaped-equivalent names", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("duplicate-manifest-key"));
    const manifestPath = path.join(f.dir, "manifest.json");
    const raw = await readFile(manifestPath, "utf8");
    const duplicated = raw.replace('"generation":1', '"generation":1,"gener\\u0061tion":1');
    assert.notEqual(duplicated, raw);
    await writeFile(manifestPath, duplicated);
    await assert.rejects(f.archive.verify(), /duplicate_json_object_key/);
  } finally { await f.close(); }
});

test("duplicate receipt object keys are rejected even when the segment digest is updated", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("duplicate-receipt-key");
    await f.archive.append(receipt);
    const manifestPath = path.join(f.dir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
    const segmentPath = path.join(f.dir, manifest.segments[0].file);
    const original = await readFile(segmentPath, "utf8");
    const duplicated = original.replace('"txId":"duplicate-receipt-key"', '"txId":"duplicate-receipt-key","txId":"duplicate-receipt-key"');
    assert.notEqual(duplicated, original);
    await writeFile(segmentPath, duplicated);
    manifest.segments[0].sha256 = digest(duplicated);
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /duplicate_json_object_key/);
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

test("RAR-24: independent archive instances fence different-ID writers without lost manifest updates", async () => {
  const f = await fixture();
  try {
    const first = new SyntheticReceiptArchive(f.dir);
    const second = new SyntheticReceiptArchive(f.dir);
    const outcomes = await Promise.all([
      first.append(makeReceipt("independent-writer-a")),
      second.append(makeReceipt("independent-writer-b"))
    ]);
    assert.deepEqual(outcomes.sort(), ["committed", "committed"]);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.deepEqual(await restarted.lookup("independent-writer-a"), makeReceipt("independent-writer-a"));
    assert.deepEqual(await restarted.lookup("independent-writer-b"), makeReceipt("independent-writer-b"));
    assert.equal((await restarted.verify()).generation, 2);
  } finally { await f.close(); }
});

test("RAR-24: independent archive instances serialize same-ID replay and reject changed identity", async () => {
  const f = await fixture();
  try {
    const first = new SyntheticReceiptArchive(f.dir);
    const second = new SyntheticReceiptArchive(f.dir);
    const same = makeReceipt("independent-same-id");
    const outcomes = await Promise.all([first.append(same), second.append(same)]);
    assert.deepEqual(outcomes.sort(), ["committed", "replayed"]);
    await assert.rejects(
      new SyntheticReceiptArchive(f.dir).append(makeReceipt("independent-same-id", { fingerprint: "changed" })),
      ReceiptConflict
    );
    assert.equal((await new SyntheticReceiptArchive(f.dir).verify()).generation, 1);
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
    const bytes = Buffer.from(JSON.stringify(bad) + "\n");
    const file = "injected-duplicate.json";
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

test("RAR-05: directory fsync failure after segment rename leaves an orphan", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeSegmentDirectorySync") throw new Error("segment_dir_fsync_failed"); } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("segment-dir-sync-1")), /segment_dir_fsync_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("segment-dir-sync-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-06: manifest directory fsync failure is not acknowledged and replay is safe", async () => {
  const f = await fixture({ fault: point => { if (point === "beforeManifestDirectorySync") throw new Error("manifest_dir_fsync_failed"); } });
  try {
    const receipt = makeReceipt("manifest-dir-sync-1");
    await assert.rejects(f.archive.append(receipt), /manifest_dir_fsync_failed/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    // The rename is visible in this process/filesystem, but durability is uncertain.
    // Recovery must recognize either the committed record or a prior generation; it
    // must never acknowledge a different transaction identity.
    const found = await restarted.lookup(receipt.txId);
    if (found) assert.deepEqual(found, receipt);
    else assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-09: simulated ENOSPC during segment write leaves no committed receipt", async () => {
  const f = await fixture({ fault: point => {
    if (point === "diskFullDuringSegmentWrite") {
      const error = new Error("ENOSPC: no space left on device");
      Object.assign(error, { code: "ENOSPC" });
      throw error;
    }
  } });
  try {
    await assert.rejects(f.archive.append(makeReceipt("disk-full-1")), /ENOSPC/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    assert.equal(await restarted.lookup("disk-full-1"), undefined);
    assert.equal((await restarted.verify()).generation, 0);
  } finally { await f.close(); }
});

test("RAR-20: complete backup restores and verifies the exact receipt set", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-backup-"));
  try {
    await source.archive.append(makeReceipt("backup-valid-1"));
    await source.archive.append(makeReceipt("backup-valid-2"));
    await source.archive.exportBackup(backup);
    await target.archive.restoreBackup(backup);
    assert.deepEqual(await target.archive.lookup("backup-valid-1"), makeReceipt("backup-valid-1"));
    assert.deepEqual(await target.archive.lookup("backup-valid-2"), makeReceipt("backup-valid-2"));
    assert.equal((await target.archive.verify()).generation, 2);
  } finally { await source.close(); await target.close(); await rm(backup, { recursive: true, force: true }); }
});

test("RAR-21: incomplete or corrupted backup is rejected without publishing a target manifest", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-backup-bad-"));
  try {
    await source.archive.append(makeReceipt("backup-bad-1"));
    await source.archive.exportBackup(backup);
    const manifest = JSON.parse(await readFile(path.join(backup, "manifest.json"), "utf8")) as Manifest;
    await rm(path.join(backup, manifest.segments[0].file));
    await assert.rejects(target.archive.restoreBackup(backup), /referenced_segment_missing/);
    assert.equal((await target.archive.verify()).generation, 0);
  } finally { await source.close(); await target.close(); await rm(backup, { recursive: true, force: true }); }
});

test("RAR-22: restoring an older backup cannot roll the target generation backward", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-backup-stale-"));
  try {
    await source.archive.append(makeReceipt("stale-backup-1"));
    await source.archive.exportBackup(backup);
    await target.archive.append(makeReceipt("target-newer-1"));
    await target.archive.append(makeReceipt("target-newer-2"));
    await assert.rejects(target.archive.restoreBackup(backup), /stale_backup_restore_rejected/);
    assert.equal((await target.archive.verify()).generation, 2);
    assert.equal(await target.archive.lookup("stale-backup-1"), undefined);
  } finally { await source.close(); await target.close(); await rm(backup, { recursive: true, force: true }); }
});


test("RAR-12: disk full during compaction preserves the old committed generation and every receipt", async () => {
  const f = await fixture();
  try {
    const receipts = [makeReceipt("compact-enospc-1"), makeReceipt("compact-enospc-2"), makeReceipt("compact-enospc-3")];
    for (const receipt of receipts) await f.archive.append(receipt);
    const before = await f.archive.verify();
    const oldFiles = before.segments.map(segment => segment.file);
    const failing = new SyntheticReceiptArchive(f.dir, {
      fault: point => {
        if (point === "diskFullDuringSegmentWrite") {
          const error = new Error("ENOSPC: no space left during compaction");
          Object.assign(error, { code: "ENOSPC" });
          throw error;
        }
      }
    });
    await assert.rejects(failing.compact(), /ENOSPC/);
    const restarted = new SyntheticReceiptArchive(f.dir);
    const after = await restarted.verify();
    assert.equal(after.generation, before.generation);
    assert.deepEqual(after.segments.map(segment => segment.file), oldFiles);
    for (const receipt of receipts) assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
  } finally { await f.close(); }
});

test("RAR-25: restart during recovery ignores temporary files and unreferenced segments repeatably", async () => {
  const f = await fixture();
  try {
    const committed = [makeReceipt("recover-committed-1"), makeReceipt("recover-committed-2")];
    for (const receipt of committed) await f.archive.append(receipt);
    const manifestBefore = await f.archive.verify();
    const orphanBytes = Buffer.from(JSON.stringify([makeReceipt("recover-orphan-1")]));
    await writeFile(path.join(f.dir, "orphan-after-crash.json"), orphanBytes);
    await writeFile(path.join(f.dir, ".manifest-interrupted.tmp"), "{partial");
    await writeFile(path.join(f.dir, ".segment-interrupted.tmp"), "[");
    for (let attempt = 0; attempt < 3; attempt++) {
      const restarted = new SyntheticReceiptArchive(f.dir);
      const recovered = await restarted.verify();
      assert.deepEqual(recovered, manifestBefore);
      for (const receipt of committed) assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
      assert.equal(await restarted.lookup("recover-orphan-1"), undefined);
      assert.equal(await restarted.append(committed[0]), "replayed");
      assert.equal((await restarted.verify()).generation, manifestBefore.generation);
    }
  } finally { await f.close(); }
});


test("RAR-23: mutation, receipt, and pending sync intent share one local commit envelope before remote retry", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-outbox-"));
  const commitPath = path.join(dir, "local-commit.json");
  const receipt = makeReceipt("outbox-crash-1");
  const envelope = {
    version: 1,
    revision: 8,
    mutation: { entity: "wallet-entry", id: "entry-1", amount: 125 },
    receipt,
    outbox: { id: "sync-outbox-outbox-crash-1", txId: receipt.txId, status: "pending", payload: { revision: 8 } }
  };
  const bytes = Buffer.from(JSON.stringify(envelope));
  const remoteEffects = new Map<string, unknown>();
  let remoteAttempts = 0;
  const deliver = async (pending: typeof envelope.outbox) => {
    remoteAttempts++;
    if (!remoteEffects.has(pending.id)) remoteEffects.set(pending.id, pending.payload);
  };
  try {
    // This one atomic file is a synthetic stand-in for a transactional local journal.
    // The injected crash is after rename: commit is durable, response/sync has not happened.
    const temp = path.join(dir, ".local-commit.tmp");
    const handle = await open(temp, "wx");
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    const commitThenCrash = async () => {
      await rename(temp, commitPath);
      const directory = await open(dir, "r");
      try { await directory.sync(); } finally { await directory.close(); }
      throw new Error("simulated_crash_before_remote_sync");
    };
    await assert.rejects(commitThenCrash(), /simulated_crash_before_remote_sync/);
    assert.equal(remoteAttempts, 0);

    // Fresh process view: the mutation, receipt, and pending outbox intent are all present.
    const recovered = JSON.parse(await readFile(commitPath, "utf8")) as typeof envelope;
    assert.deepEqual(recovered, envelope);
    assert.equal(recovered.outbox.status, "pending");
    assert.deepEqual(recovered.receipt, receipt);
    assert.deepEqual(recovered.mutation, envelope.mutation);

    // Simulate retry after restart and a lost remote acknowledgement.
    await deliver(recovered.outbox);
    await deliver(recovered.outbox);
    assert.equal(remoteAttempts, 2);
    assert.equal(remoteEffects.size, 1);
    assert.deepEqual(remoteEffects.get(recovered.outbox.id), recovered.outbox.payload);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("restore interruption before imported segment flush keeps the previous target manifest authoritative", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-segment-"));
  try {
    await source.archive.append(makeReceipt("restore-import-1"));
    await source.archive.append(makeReceipt("restore-import-2"));
    await source.archive.exportBackup(backup);
    await target.archive.append(makeReceipt("restore-target-existing"));
    const before = await target.archive.verify();
    const failing = new SyntheticReceiptArchive(target.dir, {
      fault: point => { if (point === "beforeSegmentFlush") throw new Error("restore_segment_flush_crash"); }
    });
    await assert.rejects(failing.restoreBackup(backup), /restore_segment_flush_crash/);
    const restarted = new SyntheticReceiptArchive(target.dir);
    assert.deepEqual(await restarted.verify(), before);
    assert.deepEqual(await restarted.lookup("restore-target-existing"), makeReceipt("restore-target-existing"));
    assert.equal(await restarted.lookup("restore-import-1"), undefined);
  } finally {
    await source.close(); await target.close(); await rm(backup, { recursive: true, force: true });
  }
});

test("restore interruption before manifest rename leaves imported segments uncommitted and old receipts readable", async () => {
  const source = await fixture();
  const target = await fixture();
  const backup = await mkdtemp(path.join(os.tmpdir(), "re-receipt-restore-manifest-"));
  try {
    await source.archive.append(makeReceipt("restore-publish-import-1"));
    await source.archive.append(makeReceipt("restore-publish-import-2"));
    await source.archive.exportBackup(backup);
    await target.archive.append(makeReceipt("restore-publish-existing"));
    const before = await target.archive.verify();
    const failing = new SyntheticReceiptArchive(target.dir, {
      fault: point => { if (point === "beforeManifestRename") throw new Error("restore_manifest_publish_crash"); }
    });
    await assert.rejects(failing.restoreBackup(backup), /restore_manifest_publish_crash/);
    const restarted = new SyntheticReceiptArchive(target.dir);
    assert.deepEqual(await restarted.verify(), before);
    assert.deepEqual(await restarted.lookup("restore-publish-existing"), makeReceipt("restore-publish-existing"));
    assert.equal(await restarted.lookup("restore-publish-import-1"), undefined);
    const targetFiles = new Set(await readdir(target.dir));
    const backupManifest = JSON.parse(await readFile(path.join(backup, "manifest.json"), "utf8")) as Manifest;
    const importedFiles = backupManifest.segments.filter(ref => targetFiles.has(ref.file));
    assert.ok(importedFiles.length > before.segments.length);
  } finally {
    await source.close(); await target.close(); await rm(backup, { recursive: true, force: true });
  }
});


test("streaming compaction bounds manifest segments and preserves exact historical lookup beyond cache capacity", async () => {
  const f = await fixture({ cacheEntries: 3, cacheBytes: 4096 });
  try {
    const receipts = Array.from({ length: 25 }, (_, index) => makeReceipt(`stream-history-${index}`));
    for (const receipt of receipts) await f.archive.append(receipt);
    const manifest = await f.archive.verify();
    assert.ok(manifest.segments.length < MAX_SEGMENTS_BEFORE_COMPACTION);
    assert.ok(f.archive.cacheStats().entries <= 3);
    assert.ok(f.archive.cacheStats().bytes <= 4096);
    const restarted = new SyntheticReceiptArchive(f.dir, { cacheEntries: 3, cacheBytes: 4096 });
    for (const receipt of receipts) assert.deepEqual(await restarted.lookup(receipt.txId), receipt);
    const compacted = await restarted.verify();
    assert.ok(compacted.segments.length < MAX_SEGMENTS_BEFORE_COMPACTION);
  } finally { await f.close(); }
});


test("stream reader rejects oversized receipt records and oversized manifests before materializing them", async () => {
  const f = await fixture();
  try {
    await f.archive.append(makeReceipt("bounded-record-1"));
    await assert.rejects(f.archive.append(makeReceipt("too-large-append", { outcome: "x".repeat(MAX_RECEIPT_RECORD_BYTES) })), /receipt_record_too_large/);
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    const oversized = Buffer.from(JSON.stringify(makeReceipt("bounded-record-1", { outcome: "x".repeat(MAX_RECEIPT_RECORD_BYTES) })) + "\n");
    await writeFile(path.join(f.dir, manifest.segments[0].file), oversized);
    manifest.segments[0].sha256 = digest(oversized);
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_record_too_large/);
    await writeFile(path.join(f.dir, "manifest.json"), " ".repeat(MAX_MANIFEST_BYTES + 1));
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /manifest_too_large/);
  } finally { await f.close(); }
});


test("cache hit cannot hide a modified committed segment", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("cache-corruption-1");
    await f.archive.append(receipt); // append warms the cache
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    await writeFile(
      path.join(f.dir, manifest.segments[0].file),
      JSON.stringify({ ...receipt, outcome: "tampered" }) + "\n"
    );
    await assert.rejects(f.archive.lookup(receipt.txId), /segment_digest_mismatch/);
  } finally { await f.close(); }
});

test("cache hit cannot hide a missing committed segment", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("cache-missing-1");
    await f.archive.append(receipt); // append warms the cache
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    await rm(path.join(f.dir, manifest.segments[0].file));
    await assert.rejects(f.archive.lookup(receipt.txId), /referenced_segment_missing/);
  } finally { await f.close(); }
});

test("mutating a returned receipt cannot mutate the internal cache", async () => {
  const f = await fixture();
  try {
    const receipt = makeReceipt("cache-immutable-1");
    await f.archive.append(receipt);
    const first = await f.archive.lookup(receipt.txId);
    assert.ok(first);
    first.outcome = "caller-mutated";
    assert.deepEqual(await f.archive.lookup(receipt.txId), receipt);
  } finally { await f.close(); }
});


test("manifest rejects null segment references and malformed digests with typed integrity errors", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
      version: 2, generation: 1, segments: [null]
    }));
    await assert.rejects(f.archive.verify(), /manifest_invalid_segment_reference/);
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
      version: 2, generation: 1, segments: [{ file: "segment-a.ndjson", sha256: "not-a-digest" }]
    }));
    await assert.rejects(f.archive.verify(), /manifest_invalid_segment_reference/);
  } finally { await f.close(); }
});

test("receipt schema rejects negative revisions, invalid timestamps, and unknown fields", async () => {
  const f = await fixture();
  try {
    const invalidRows = [
      { ...makeReceipt("schema-negative"), baseRevision: -1 },
      { ...makeReceipt("schema-time"), committedAt: "yesterday" },
      { ...makeReceipt("schema-extra"), unexpected: true }
    ];
    for (let index = 0; index < invalidRows.length; index++) {
      const bytes = Buffer.from(JSON.stringify(invalidRows[index]) + "\n");
      const file = `schema-invalid-${index}.ndjson`;
      await writeFile(path.join(f.dir, file), bytes);
      await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
        version: 2, generation: index + 1, segments: [{ file, sha256: digest(bytes) }]
      }));
      await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_invalid_record/);
    }
  } finally { await f.close(); }
});

test("receipt schema rejects null and array records as typed integrity failures", async () => {
  const f = await fixture();
  try {
    for (const [index, row] of [null, []].entries()) {
      const bytes = Buffer.from(JSON.stringify(row) + "\n");
      const file = `schema-nonobject-${index}.ndjson`;
      await writeFile(path.join(f.dir, file), bytes);
      await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify({
        version: 2, generation: index + 1, segments: [{ file, sha256: digest(bytes) }]
      }));
      await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /segment_invalid_record/);
    }
  } finally { await f.close(); }
});


test("writeAll retries short writes until the complete buffer is persisted", async () => {
  const target = Buffer.alloc(6);
  let calls = 0;
  const shortWriter = {
    async write(buffer: Buffer, offset: number, length: number, position: number) {
      const bytesWritten = Math.min(2, length);
      buffer.copy(target, position, offset, offset + bytesWritten);
      calls++;
      return { bytesWritten };
    }
  };
  await writeAll(shortWriter, Buffer.from("abcdef"), 0);
  assert.equal(target.toString(), "abcdef");
  assert.equal(calls, 3);
});

test("writeAll fails closed when a filesystem writer makes zero progress", async () => {
  const stalledWriter = {
    async write() { return { bytesWritten: 0 }; }
  };
  await assert.rejects(
    writeAll(stalledWriter, Buffer.from("cannot-progress"), 0),
    /filesystem_write_no_progress/
  );
});


test("manifest and segment readers reject symbolic-link substitution", async () => {
  const f = await fixture();
  const outside = await mkdtemp(path.join(os.tmpdir(), "re-receipt-outside-"));
  try {
    const receipt = makeReceipt("symlink-segment-1");
    await f.archive.append(receipt);
    const manifestPath = path.join(f.dir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
    const segmentPath = path.join(f.dir, manifest.segments[0].file);
    const outsideSegment = path.join(outside, "outside-segment.ndjson");
    await writeFile(outsideSegment, JSON.stringify(receipt) + "\n");
    await rm(segmentPath);
    await symlink(outsideSegment, segmentPath);
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /archive_path_not_regular_file/);

    const outsideManifest = path.join(outside, "outside-manifest.json");
    await writeFile(outsideManifest, JSON.stringify({ version: 2, generation: 0, segments: [] }));
    await rm(manifestPath);
    await symlink(outsideManifest, manifestPath);
    await assert.rejects(new SyntheticReceiptArchive(f.dir).verify(), /archive_path_not_regular_file/);
  } finally {
    await f.close();
    await rm(outside, { recursive: true, force: true });
  }
});


test("ARCHIVE-SEG-01: compaction streams into multiple row- and byte-bounded base segments", async () => {
  const f = await fixture({ maxSegmentRecords: 2, maxSegmentBytes: 1024 });
  try {
    for (let i = 0; i < 5; i++) await f.archive.append(makeReceipt(`seg-row-${i}`));
    await f.archive.compact();
    const manifest = await f.archive.verify();
    if (manifest.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(manifest.baseSegmentCount, 3);
    assert.equal(manifest.segments.length, 3);
    let total = 0;
    for (const ref of manifest.segments) {
      const bytes = await readFile(path.join(f.dir, ref.file));
      assert.ok(bytes.length <= 1024);
      const rows = bytes.toString("utf8").trim().split("\n");
      assert.ok(rows.length <= 2);
      total += rows.length;
    }
    assert.equal(total, 5);
    for (let i = 0; i < 5; i++) assert.deepEqual(await f.archive.lookup(`seg-row-${i}`), makeReceipt(`seg-row-${i}`));
  } finally { await f.close(); }
});

test("ARCHIVE-SEG-02: base segments do not trigger repeated compaction when new delta segments are appended", async () => {
  const f = await fixture({ maxSegmentRecords: 2, maxSegmentBytes: 1024 });
  try {
    for (let i = 0; i < 5; i++) await f.archive.append(makeReceipt(`base-${i}`));
    await f.archive.compact();
    const base = await f.archive.verify();
    if (base.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(base.baseSegmentCount, base.segments.length);
    for (let i = 0; i < 8; i++) await f.archive.append(makeReceipt(`delta-${i}`));
    const compacted = await f.archive.verify();
    if (compacted.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(compacted.baseSegmentCount, compacted.segments.length);
    assert.equal(compacted.segments.length, 7);
    const generation = compacted.generation;
    const baseCount = compacted.baseSegmentCount;
    await f.archive.append(makeReceipt("after-compaction-delta"));
    const after = await f.archive.verify();
    assert.equal(after.generation, generation + 1);
    if (after.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(after.baseSegmentCount, baseCount);
    assert.equal(after.segments.length, baseCount + 1);
  } finally { await f.close(); }
});

test("ARCHIVE-SEG-03: compaction splits on byte budget even before row-count budget", async () => {
  const f = await fixture({ maxSegmentRecords: 100, maxSegmentBytes: 500 });
  try {
    const first = makeReceipt("byte-a", { fingerprint: "a".repeat(250) });
    const second = makeReceipt("byte-b", { fingerprint: "b".repeat(250) });
    assert.ok(Buffer.byteLength(JSON.stringify(first) + "\n") <= 500);
    assert.ok(Buffer.byteLength(JSON.stringify(second) + "\n") <= 500);
    await f.archive.append(first);
    await f.archive.append(second);
    await f.archive.compact();
    const manifest = await f.archive.verify();
    assert.equal(manifest.segments.length, 2);
    for (const ref of manifest.segments) {
      const bytes = await readFile(path.join(f.dir, ref.file));
      assert.ok(bytes.length <= 500);
      assert.equal(bytes.toString("utf8").trim().split("\n").length, 1);
    }
  } finally { await f.close(); }
});

test("ARCHIVE-SEG-04: interrupted staged segment publication removes every uncommitted compacted segment", async () => {
  let armed = false;
  let renamed = 0;
  const f = await fixture({
    maxSegmentRecords: 1,
    fault: point => {
      if (armed && point === "afterSegmentRename" && ++renamed === 2) {
        throw new Error("compact_second_segment_interrupted");
      }
    }
  });
  try {
    for (let i = 0; i < 3; i++) await f.archive.append(makeReceipt(`rollback-${i}`));
    const before = await f.archive.verify();
    const namesBefore = new Set(await readdir(f.dir));
    armed = true;
    await assert.rejects(f.archive.compact(), /compact_second_segment_interrupted/);
    const after = await f.archive.verify();
    assert.deepEqual(after, before);
    const namesAfter = await readdir(f.dir);
    const unexpected = namesAfter.filter(name => !namesBefore.has(name) && (name.startsWith("compact-") || name.startsWith(".compact-")));
    assert.deepEqual(unexpected, []);
  } finally { await f.close(); }
});

test("ARCHIVE-SEG-05: lost acknowledgement after manifest rename keeps all newly referenced segments verifiable", async () => {
  let armed = false;
  const f = await fixture({
    maxSegmentRecords: 2,
    fault: point => { if (armed && point === "afterManifestRename") throw new Error("compact_manifest_ack_lost"); }
  });
  try {
    for (let i = 0; i < 5; i++) await f.archive.append(makeReceipt(`ack-${i}`));
    const before = await f.archive.verify();
    armed = true;
    await assert.rejects(f.archive.compact(), /compact_manifest_ack_lost/);
    const after = await f.archive.verify();
    assert.equal(after.generation, before.generation + 1);
    if (after.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(after.baseSegmentCount, after.segments.length);
    for (let i = 0; i < 5; i++) assert.deepEqual(await f.archive.lookup(`ack-${i}`), makeReceipt(`ack-${i}`));
  } finally { await f.close(); }
});

test("ARCHIVE-SEG-06: directory-sync failure after manifest rename is uncertain but does not delete referenced segments", async () => {
  let armed = false;
  const f = await fixture({
    maxSegmentRecords: 2,
    fault: point => { if (armed && point === "beforeManifestDirectorySync") throw new Error("compact_directory_sync_failed"); }
  });
  try {
    for (let i = 0; i < 5; i++) await f.archive.append(makeReceipt(`dirsync-${i}`));
    const before = await f.archive.verify();
    armed = true;
    await assert.rejects(f.archive.compact(), /compact_directory_sync_failed/);
    const after = await f.archive.verify();
    assert.equal(after.generation, before.generation + 1);
    assert.equal(after.version, 3);
    assert.equal(after.baseSegmentCount, after.segments.length);
    for (let i = 0; i < 5; i++) assert.ok(await f.archive.lookup(`dirsync-${i}`));
  } finally { await f.close(); }
});


test("ARCHIVE-SORT-01: duplicate validation uses bounded sorted runs and bounded merge fan-in", async () => {
  const f = await fixture({ maxDuplicateRunBytes: 512, duplicateMergeFanIn: 2 });
  try {
    for (let i = 0; i < 20; i++) await f.archive.append(makeReceipt("external-sort-" + String(i).padStart(3, "0")));
    await f.archive.verify();
    const stats = f.archive.duplicateValidationStats();
    assert.ok(stats.runsCreated > 1);
    assert.ok(stats.mergePasses > 0);
    assert.ok(stats.maxBufferedBytes <= 512);
    assert.ok(stats.maxMergeReaders <= 2);
    assert.ok(stats.maxRetainedRunPaths <= MAX_DUPLICATE_RUN_LEVELS);
    for (let i = 0; i < 20; i++) {
      assert.deepEqual(await f.archive.lookup("external-sort-" + String(i).padStart(3, "0")), makeReceipt("external-sort-" + String(i).padStart(3, "0")));
    }
  } finally { await f.close(); }
});

test("ARCHIVE-SORT-02: duplicate IDs with matching identity are rejected by the sorted-run validator", async () => {
  const f = await fixture({ maxDuplicateRunBytes: 512, duplicateMergeFanIn: 2 });
  try {
    const receipt = makeReceipt("same-identity-duplicate");
    await f.archive.append(receipt);
    const manifest = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8")) as Manifest;
    const bytes = Buffer.from(JSON.stringify(receipt) + "\n");
    const file = "injected-same-identity-duplicate.ndjson";
    await writeFile(path.join(f.dir, file), bytes);
    manifest.generation++;
    manifest.segments.push({ file, sha256: digest(bytes) });
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(f.archive.verify(), /duplicate_id/);
  } finally { await f.close(); }
});

test("ARCHIVE-SORT-03: duplicate-run creation interruption cleans scratch files and leaves the archive verifiable", async () => {
  let armed = false;
  const f = await fixture({
    maxDuplicateRunBytes: 512,
    fault: point => { if (armed && point === "afterDuplicateRunFlush") throw new Error("duplicate_run_flush_interrupted"); }
  });
  try {
    await f.archive.append(makeReceipt("run-cleanup-a"));
    await f.archive.append(makeReceipt("run-cleanup-b"));
    armed = true;
    await assert.rejects(f.archive.verify(), /duplicate_run_flush_interrupted/);
    armed = false;
    assert.equal((await f.archive.verify()).generation, 2);
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".duplicate-run-")), false);
  } finally { await f.close(); }
});

test("ARCHIVE-SORT-04: duplicate-run merge interruption cleans scratch files and preserves source segments", async () => {
  let armed = false;
  const f = await fixture({
    maxDuplicateRunBytes: 512,
    duplicateMergeFanIn: 2,
    fault: point => { if (armed && point === "beforeDuplicateMergeFlush") throw new Error("duplicate_merge_interrupted"); }
  });
  try {
    for (let i = 0; i < 12; i++) await f.archive.append(makeReceipt("merge-cleanup-" + i));
    const manifestBefore = await f.archive.verify();
    const segmentNames = new Set(manifestBefore.segments.map(ref => ref.file));
    armed = true;
    await assert.rejects(f.archive.verify(), /duplicate_merge_interrupted/);
    armed = false;
    assert.deepEqual(await f.archive.verify(), manifestBefore);
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".duplicate-run-")), false);
    for (const name of segmentNames) assert.ok((await readdir(f.dir)).includes(name));
  } finally { await f.close(); }
});


test("ARCHIVE-BACKUP-01: multi-segment export and restore preserve the complete compacted archive", async () => {
  const source = await fixture({ maxSegmentRecords: 2, maxSegmentBytes: 1024 });
  const target = await fixture({ maxSegmentRecords: 2, maxSegmentBytes: 1024 });
  const backupDir = path.join(source.dir, "multi-backup");
  try {
    for (let i = 0; i < 5; i++) await source.archive.append(makeReceipt("backup-multi-" + i));
    await source.archive.compact();
    const sourceManifest = await source.archive.verify();
    if (sourceManifest.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(sourceManifest.segments.length, 3);
    await source.archive.exportBackup(backupDir);
    const backupManifest = await new SyntheticReceiptArchive(backupDir).verify();
    assert.equal(backupManifest.segments.length, 3);
    await target.archive.restoreBackup(backupDir);
    const restored = await target.archive.verify();
    assert.equal(restored.generation, sourceManifest.generation);
    assert.equal(restored.segments.length, 3);
    if (restored.version !== 3) throw new Error("manifest_v3_expected");
    assert.equal(restored.baseSegmentCount, 3);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await target.archive.lookup("backup-multi-" + i), makeReceipt("backup-multi-" + i));
    }
  } finally { await source.close(); await target.close(); }
});

test("ARCHIVE-BACKUP-02: interrupted multi-segment export leaves no published backup manifest and can retry", async () => {
  let armed = false;
  let renamed = 0;
  const source = await fixture({
    maxSegmentRecords: 2,
    fault: point => {
      if (armed && point === "afterBackupSegmentRename" && ++renamed === 2) {
        throw new Error("backup_second_segment_rename_interrupted");
      }
    }
  });
  const backupDir = path.join(source.dir, "retry-backup");
  try {
    for (let i = 0; i < 5; i++) await source.archive.append(makeReceipt("backup-retry-" + i));
    await source.archive.compact();
    armed = true;
    await assert.rejects(source.archive.exportBackup(backupDir), /backup_second_segment_rename_interrupted/);
    await assert.rejects(access(path.join(backupDir, "manifest.json")), { code: "ENOENT" });
    armed = false;
    await source.archive.exportBackup(backupDir);
    const manifest = await new SyntheticReceiptArchive(backupDir).verify();
    assert.equal(manifest.segments.length, 3);
    for (const ref of manifest.segments) assert.ok((await readdir(backupDir)).includes(ref.file));
  } finally { await source.close(); }
});

test("ARCHIVE-BACKUP-03: lost acknowledgement after backup manifest rename leaves a verifiable backup", async () => {
  let armed = false;
  const source = await fixture({
    maxSegmentRecords: 2,
    fault: point => { if (armed && point === "afterBackupManifestRename") throw new Error("backup_manifest_ack_lost"); }
  });
  const backupDir = path.join(source.dir, "ambiguous-backup");
  try {
    for (let i = 0; i < 5; i++) await source.archive.append(makeReceipt("backup-ambiguous-" + i));
    await source.archive.compact();
    armed = true;
    await assert.rejects(source.archive.exportBackup(backupDir), /backup_manifest_ack_lost/);
    const manifest = await new SyntheticReceiptArchive(backupDir).verify();
    assert.equal(manifest.segments.length, 3);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await new SyntheticReceiptArchive(backupDir).lookup("backup-ambiguous-" + i), makeReceipt("backup-ambiguous-" + i));
    }
  } finally { await source.close(); }
});

test("ARCHIVE-BACKUP-04: interrupted restore after multiple segment renames retries without early manifest publication", async () => {
  let armed = false;
  let renamed = 0;
  const source = await fixture({ maxSegmentRecords: 2 });
  const target = await fixture({
    maxSegmentRecords: 2,
    fault: point => {
      if (armed && point === "afterRestoreSegmentRename" && ++renamed === 2) {
        throw new Error("restore_second_segment_rename_interrupted");
      }
    }
  });
  const backupDir = path.join(source.dir, "restore-multi-backup");
  try {
    for (let i = 0; i < 5; i++) await source.archive.append(makeReceipt("restore-multi-" + i));
    await source.archive.compact();
    await source.archive.exportBackup(backupDir);
    armed = true;
    await assert.rejects(target.archive.restoreBackup(backupDir), /restore_second_segment_rename_interrupted/);
    const unchanged = JSON.parse(await readFile(path.join(target.dir, "manifest.json"), "utf8")) as Manifest;
    assert.equal(unchanged.generation, 0);
    assert.equal(unchanged.segments.length, 0);
    armed = false;
    await target.archive.restoreBackup(backupDir);
    const restored = await target.archive.verify();
    assert.equal(restored.segments.length, 3);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await target.archive.lookup("restore-multi-" + i), makeReceipt("restore-multi-" + i));
    }
  } finally { await source.close(); await target.close(); }
});


test("ARCHIVE-BACKUP-05: interrupted backup-manifest write removes only its temporary file and can retry", async () => {
  let armed = false;
  const source = await fixture({
    maxSegmentRecords: 2,
    fault: point => { if (armed && point === "afterManifestPartialWrite") throw new Error("backup_manifest_partial_write"); }
  });
  const backupDir = path.join(source.dir, "manifest-write-backup");
  try {
    for (let i = 0; i < 5; i++) await source.archive.append(makeReceipt("backup-manifest-write-" + i));
    await source.archive.compact();
    armed = true;
    await assert.rejects(source.archive.exportBackup(backupDir), /backup_manifest_partial_write/);
    await assert.rejects(access(path.join(backupDir, "manifest.json")), { code: "ENOENT" });
    assert.equal((await readdir(backupDir)).some(name => name.startsWith(".manifest-")), false);
    armed = false;
    await source.archive.exportBackup(backupDir);
    assert.equal((await new SyntheticReceiptArchive(backupDir).verify()).segments.length, 3);
  } finally { await source.close(); }
});

test("ARCHIVE-PINNED-01: append, lookup, compaction, backup and restore remain anchored after ancestor substitution", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-archive-pinned-integration-"));
  const trustedParent = path.join(root, "trusted-parent");
  const displacedParent = path.join(root, "trusted-parent-displaced");
  const attackerParent = path.join(root, "attacker-parent");
  const sourceDir = path.join(trustedParent, "source");
  const targetDir = path.join(trustedParent, "target");
  const attackerSource = path.join(attackerParent, "source");
  const attackerTarget = path.join(attackerParent, "target");
  const backupDir = path.join(root, "backup");
  await mkdir(sourceDir, { recursive: true });
  await mkdir(targetDir, { recursive: true });
  await mkdir(attackerSource, { recursive: true });
  await mkdir(attackerTarget, { recursive: true });
  const empty = JSON.stringify({ version: 2, generation: 0, segments: [] });
  await writeFile(path.join(sourceDir, "manifest.json"), empty);
  await writeFile(path.join(targetDir, "manifest.json"), empty);
  await writeFile(path.join(attackerSource, "manifest.json"), empty);
  await writeFile(path.join(attackerTarget, "manifest.json"), empty);

  const sourcePinned = await openTrustedDirectoryChain(sourceDir);
  const targetPinned = await openTrustedDirectoryChain(targetDir);
  const source = new SyntheticReceiptArchive(sourcePinned.path, { maxSegmentRecords: 2 });
  const target = new SyntheticReceiptArchive(targetPinned.path, { maxSegmentRecords: 2 });
  try {
    await rename(trustedParent, displacedParent);
    await symlink(attackerParent, trustedParent, "dir");

    for (let i = 0; i < 5; i++) await source.append(makeReceipt("pinned-integration-" + i));
    await source.compact();
    const sourceManifest = await source.verify();
    assert.ok(sourceManifest.segments.length >= 2);
    assert.deepEqual(await source.lookup("pinned-integration-3"), makeReceipt("pinned-integration-3"));

    await source.exportBackup(backupDir);
    const backupArchive = new SyntheticReceiptArchive(backupDir);
    const backupManifest = await backupArchive.verify();
    assert.equal(backupManifest.segments.length, sourceManifest.segments.length);

    await target.restoreBackup(backupDir);
    const restored = await target.verify();
    assert.equal(restored.generation, sourceManifest.generation);
    assert.deepEqual(await target.lookup("pinned-integration-4"), makeReceipt("pinned-integration-4"));

    const attackedSource = JSON.parse(await readFile(path.join(attackerSource, "manifest.json"), "utf8")) as Manifest;
    const attackedTarget = JSON.parse(await readFile(path.join(attackerTarget, "manifest.json"), "utf8")) as Manifest;
    assert.equal(attackedSource.generation, 0);
    assert.equal(attackedTarget.generation, 0);
    const anchoredSource = JSON.parse(await readFile(path.join(displacedParent, "source", "manifest.json"), "utf8")) as Manifest;
    const anchoredTarget = JSON.parse(await readFile(path.join(displacedParent, "target", "manifest.json"), "utf8")) as Manifest;
    assert.ok(anchoredSource.generation > 0);
    assert.ok(anchoredTarget.generation > 0);
  } finally {
    await sourcePinned.close();
    await targetPinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("BACKUP-PIN-INTEGRATION-01: archive export and restore use independently pinned backup destination and source", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-backup-pin-integration-"));
  const trustedParent = path.join(root, "trusted-parent");
  const displacedParent = path.join(root, "trusted-parent-displaced");
  const attackerParent = path.join(root, "attacker-parent");
  const sourceDir = path.join(trustedParent, "archive-source");
  const backupDir = path.join(trustedParent, "backup-destination");
  const targetDir = path.join(trustedParent, "restore-target");
  const attackerSource = path.join(attackerParent, "archive-source");
  const attackerBackup = path.join(attackerParent, "backup-destination");
  const attackerTarget = path.join(attackerParent, "restore-target");
  await Promise.all([
    mkdir(sourceDir, { recursive: true }),
    mkdir(backupDir, { recursive: true }),
    mkdir(targetDir, { recursive: true }),
    mkdir(attackerSource, { recursive: true }),
    mkdir(attackerBackup, { recursive: true }),
    mkdir(attackerTarget, { recursive: true })
  ]);
  const empty = JSON.stringify({ version: 2, generation: 0, segments: [] });
  for (const dir of [sourceDir, targetDir, attackerSource, attackerBackup, attackerTarget]) {
    await writeFile(path.join(dir, "manifest.json"), empty);
  }
  await writeFile(path.join(attackerBackup, "sentinel.txt"), "attacker-backup-preserved");
  await writeFile(path.join(attackerTarget, "sentinel.txt"), "attacker-target-preserved");

  const sourcePin = await openTrustedDirectoryChain(sourceDir);
  const backupPin = await openTrustedDirectoryChain(backupDir);
  const targetPin = await openTrustedDirectoryChain(targetDir);
  const source = new SyntheticReceiptArchive(sourcePin.path, { maxSegmentRecords: 2 });
  const target = new SyntheticReceiptArchive(targetPin.path, { maxSegmentRecords: 2 });
  try {
    await rename(trustedParent, displacedParent);
    await symlink(attackerParent, trustedParent, "dir");

    for (let i = 0; i < 5; i++) await source.append(makeReceipt("backup-pin-integration-" + i));
    await source.compact();
    const original = await source.verify();

    // Export receives the separately pinned destination capability path.
    await source.exportBackupPinned(backupPin);
    const exported = await new SyntheticReceiptArchive(backupPin.path).verify();
    assert.equal(exported.generation, original.generation);
    assert.equal(exported.segments.length, original.segments.length);

    // Restore receives the separately pinned backup-source capability path.
    await target.restoreBackupPinned(backupPin);
    const restored = await target.verify();
    assert.equal(restored.generation, original.generation);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await target.lookup("backup-pin-integration-" + i), makeReceipt("backup-pin-integration-" + i));
    }

    assert.equal(await readFile(path.join(attackerBackup, "sentinel.txt"), "utf8"), "attacker-backup-preserved");
    assert.equal(await readFile(path.join(attackerTarget, "sentinel.txt"), "utf8"), "attacker-target-preserved");
    assert.equal(JSON.parse(await readFile(path.join(attackerBackup, "manifest.json"), "utf8")).generation, 0);
    assert.equal(JSON.parse(await readFile(path.join(attackerTarget, "manifest.json"), "utf8")).generation, 0);
    assert.ok(JSON.parse(await readFile(path.join(displacedParent, "backup-destination", "manifest.json"), "utf8")).generation > 0);
    assert.ok(JSON.parse(await readFile(path.join(displacedParent, "restore-target", "manifest.json"), "utf8")).generation > 0);
  } finally {
    await sourcePin.close();
    await backupPin.close();
    await targetPin.close();
    await rm(root, { recursive: true, force: true });
  }
});


test("BACKUP-PIN-INTEGRATION-02: pinned export and restore recover after segment-publication interruption", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-backup-pin-faults-"));
  const sourceDir = path.join(root, "source");
  const backupDir = path.join(root, "backup");
  const targetDir = path.join(root, "target");
  await Promise.all([mkdir(sourceDir), mkdir(backupDir), mkdir(targetDir)]);
  const empty = JSON.stringify({ version: 2, generation: 0, segments: [] });
  await writeFile(path.join(sourceDir, "manifest.json"), empty);
  await writeFile(path.join(targetDir, "manifest.json"), empty);
  const sourcePin = await openTrustedDirectoryChain(sourceDir);
  const backupPin = await openTrustedDirectoryChain(backupDir);
  const targetPin = await openTrustedDirectoryChain(targetDir);
  let failExport = true;
  let failRestore = true;
  const source = new SyntheticReceiptArchive(sourcePin.path, {
    maxSegmentRecords: 2,
    fault: point => {
      if (failExport && point === "afterBackupSegmentRename") {
        failExport = false;
        throw new Error("pinned_export_segment_publication_interrupted");
      }
    }
  });
  const target = new SyntheticReceiptArchive(targetPin.path, {
    fault: point => {
      if (failRestore && point === "afterRestoreSegmentRename") {
        failRestore = false;
        throw new Error("pinned_restore_segment_publication_interrupted");
      }
    }
  });
  try {
    for (let i = 0; i < 5; i++) await source.append(makeReceipt("backup-pin-fault-" + i));
    await source.compact();

    await assert.rejects(
      source.exportBackup(backupPin.path),
      /pinned_export_segment_publication_interrupted/
    );
    await assert.rejects(access(path.join(backupDir, "manifest.json")), { code: "ENOENT" });

    // Retry uses a new backup generation ID; the interrupted export's orphan
    // segment remains unreferenced and cannot become authoritative by itself.
    await source.exportBackup(backupPin.path);
    const backupManifest = await new SyntheticReceiptArchive(backupPin.path).verify();
    assert.ok(backupManifest.segments.length > 0);

    await assert.rejects(
      target.restoreBackup(backupPin.path),
      /pinned_restore_segment_publication_interrupted/
    );
    const stillUnpublished = JSON.parse(await readFile(path.join(targetDir, "manifest.json"), "utf8")) as Manifest;
    assert.equal(stillUnpublished.generation, 0);
    assert.equal(stillUnpublished.segments.length, 0);

    const recoveredTarget = new SyntheticReceiptArchive(targetPin.path);
    await recoveredTarget.restoreBackupPinned(backupPin);
    const restored = await recoveredTarget.verify();
    assert.equal(restored.generation, backupManifest.generation);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await recoveredTarget.lookup("backup-pin-fault-" + i), makeReceipt("backup-pin-fault-" + i));
    }
  } finally {
    await sourcePin.close();
    await backupPin.close();
    await targetPin.close();
    await rm(root, { recursive: true, force: true });
  }
});


test("BACKUP-PIN-API-01: pinned backup APIs reject path strings, forged objects and closed capabilities", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-backup-pin-api-"));
  const pin = await openTrustedDirectoryChain(root);
  const archive = new SyntheticReceiptArchive(root);
  try {
    await assert.rejects(
      archive.exportBackupPinned(root as unknown as { path: string }),
      /backup_destination_capability_required/
    );
    await assert.rejects(
      archive.restoreBackupPinned(root as unknown as { path: string }),
      /backup_source_capability_required/
    );
    await assert.rejects(
      archive.exportBackupPinned({ path: root }),
      /backup_destination_capability_required/
    );
    await assert.rejects(
      archive.restoreBackupPinned({ path: root }),
      /backup_source_capability_required/
    );
    await pin.close();
    await assert.rejects(
      archive.exportBackupPinned(pin),
      /backup_destination_capability_required/
    );
    await assert.rejects(
      archive.restoreBackupPinned(pin),
      /backup_source_capability_required/
    );
  } finally {
    await pin.close();
    await rm(root, { recursive: true, force: true });
  }
});
