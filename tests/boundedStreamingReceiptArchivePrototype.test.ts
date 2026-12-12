import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, opendir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Isolated test-only archive protocol. Source and compacted generations are
 * JSONL. Verification externally sorts bounded chunks by the full transaction
 * ID, then checks duplicates in a bounded-fan-in merge. No production imports.
 */
type Receipt = { txId: string; actorId: string; fingerprint: string; endpoint: string;
  method: string; baseRevision: number; committedAt: string; outcome: string };
type Options = { chunkRecords?: number; fanIn?: number; readBytes?: number; maxLineBytes?: number;
  fault?: (point: "afterRunFlush" | "duringFinalWrite" | "beforeManifestRename") => void };
type Row = { txId: string; receipt: Receipt };
const valid = (v: unknown): v is Receipt => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  const keys = ["txId","actorId","fingerprint","endpoint","method","baseRevision","committedAt","outcome"];
  return Object.keys(r).length === keys.length && keys.every(k => Object.hasOwn(r,k)) &&
    ["txId","actorId","fingerprint","endpoint","method","committedAt","outcome"].every(k => typeof r[k] === "string" && !!(r[k] as string).trim()) &&
    Number.isSafeInteger(r.baseRevision) && (r.baseRevision as number) >= 0 &&
    Number.isFinite(Date.parse(r.committedAt as string));
};
const line = (r: Receipt) => Buffer.from(JSON.stringify(r) + "\n");

class BoundedStreamingArchive {
  private readonly chunk: number;
  private readonly fanIn: number;
  private readonly readBytes: number;
  private readonly maxLine: number;
  private metrics = { maxBufferedRecords: 0, maxOpenReaders: 0, maxReadBytes: 0, maxRetainedRunPaths: 0, recordsProcessed: 0 };
  constructor(private readonly dir: string, private readonly options: Options = {}) {
    this.chunk = options.chunkRecords ?? 32; this.fanIn = options.fanIn ?? 4;
    this.readBytes = options.readBytes ?? 1024; this.maxLine = options.maxLineBytes ?? 4096;
    if (!Number.isSafeInteger(this.chunk) || this.chunk < 1 || !Number.isSafeInteger(this.fanIn) || this.fanIn < 2 ||
      !Number.isSafeInteger(this.readBytes) || this.readBytes < 1 || !Number.isSafeInteger(this.maxLine) || this.maxLine < 128)
      throw new Error("invalid_resource_bounds");
  }
  stats() { return { ...this.metrics }; }
  private async *readLines(file: string): AsyncGenerator<Buffer> {
    const h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let carry = Buffer.alloc(0);
    try {
      const buf = Buffer.alloc(this.readBytes);
      while (true) {
        const { bytesRead } = await h.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        this.metrics.maxReadBytes = Math.max(this.metrics.maxReadBytes, bytesRead);
        const joined = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : Buffer.from(buf.subarray(0, bytesRead));
        let start = 0;
        for (let i = 0; i < joined.length; i++) if (joined[i] === 10) {
          const part = joined.subarray(start, i);
          if (!part.length || part.length > this.maxLine) throw new Error("archive_record_invalid_size");
          yield Buffer.from(part); start = i + 1;
        }
        carry = Buffer.from(joined.subarray(start));
        if (carry.length > this.maxLine) throw new Error("archive_record_oversized");
      }
      if (carry.length) {
        if (carry.length > this.maxLine) throw new Error("archive_record_oversized");
        yield carry;
      }
    } finally { await h.close(); }
  }
  private async *readRun(file: string): AsyncGenerator<Row> {
    for await (const bytes of this.readLines(file)) {
      let parsed: unknown;
      try { parsed = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("archive_run_invalid_json"); }
      if (!valid(parsed)) throw new Error("archive_run_invalid");
      yield { txId: parsed.txId, receipt: parsed };
    }
  }
  private async writeRun(rows: Row[], file: string) {
    rows.sort((a,b) => a.txId < b.txId ? -1 : a.txId > b.txId ? 1 : 0);
    const h = await open(file, "wx", 0o600);
    try {
      for (const row of rows) await h.writeFile(line(row.receipt));
      await h.sync();
    } finally { await h.close(); }
    this.options.fault?.("afterRunFlush");
  }
  private async mergeGroup(inputs: string[], output?: string): Promise<number> {
    const iterators = inputs.map(p => this.readRun(p)[Symbol.asyncIterator]());
    this.metrics.maxOpenReaders = Math.max(this.metrics.maxOpenReaders, iterators.length);
    this.metrics.maxRetainedRunPaths = Math.max(this.metrics.maxRetainedRunPaths, inputs.length);
    const current = await Promise.all(iterators.map(i => i.next()));
    const out = output ? await open(output, "wx", 0o600) : undefined;
    let previous: string | undefined, count = 0;
    try {
      while (true) {
        let selected = -1;
        for (let i = 0; i < current.length; i++)
          if (!current[i].done && (selected < 0 || current[i].value.txId < current[selected].value.txId)) selected = i;
        if (selected < 0) break;
        const row = current[selected].value;
        if (row.txId === previous) throw new Error("duplicate_receipt_id");
        previous = row.txId; count++;
        if (out) {
          const bytes = line(row.receipt);
          await out.writeFile(bytes);
          this.options.fault?.("duringFinalWrite");
        }
        current[selected] = await iterators[selected].next();
      }
      if (out) await out.sync();
      return count;
    } finally {
      await out?.close();
      await Promise.all(iterators.map(i => i.return?.(undefined as never)));
    }
  }
  private runPath(workDir: string, pass: number, index: number): string {
    return path.join(workDir, `pass-${pass}-run-${String(index).padStart(12, "0")}.jsonl`);
  }
  private async buildRuns(source: string, workDir: string): Promise<number> {
    let runCount = 0;
    let rows: Row[] = [];
    const flush = async () => {
      if (!rows.length) return;
      const current = rows;
      await this.writeRun(current, this.runPath(workDir, 0, runCount));
      runCount++;
      rows = [];
    };
    for await (const bytes of this.readLines(source)) {
      let parsed: unknown;
      try { parsed = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("archive_record_invalid_json"); }
      if (!valid(parsed)) throw new Error("archive_receipt_invalid");
      rows.push({ txId: parsed.txId, receipt: parsed });
      this.metrics.recordsProcessed++;
      this.metrics.maxBufferedRecords = Math.max(this.metrics.maxBufferedRecords, rows.length);
      if (rows.length >= this.chunk) await flush();
    }
    await flush();
    return runCount;
  }
  private async reduceRuns(workDir: string, initialCount: number, finalPath?: string): Promise<number> {
    let runCount = initialCount;
    let pass = 0;
    while (runCount > this.fanIn) {
      const nextCount = Math.ceil(runCount / this.fanIn);
      for (let group = 0; group < nextCount; group++) {
        const start = group * this.fanIn;
        const length = Math.min(this.fanIn, runCount - start);
        const inputs = Array.from({ length }, (_, i) => this.runPath(workDir, pass, start + i));
        const merged = this.runPath(workDir, pass + 1, group);
        await this.mergeGroup(inputs, merged);
        await Promise.all(inputs.map(p => rm(p, { force: true })));
      }
      runCount = nextCount;
      pass++;
    }
    const finalInputs = Array.from({ length: runCount }, (_, i) => this.runPath(workDir, pass, i));
    return this.mergeGroup(finalInputs, finalPath);
  }
  private async cleanup() {
    const d = await opendir(this.dir);
    for await (const e of d) if (e.name.startsWith(".verify-run-") || e.name.startsWith(".verify-merge-") || e.name.endsWith(".tmp"))
      await rm(path.join(this.dir,e.name), { force: true });
  }
  async verify(source: string): Promise<number> {
    const workDir = path.join(this.dir, ".verify-work-" + randomUUID());
    await mkdir(workDir, { mode: 0o700 });
    try {
      const runs = await this.buildRuns(source, workDir);
      return await this.reduceRuns(workDir, runs);
    } finally {
      await rm(workDir, { recursive: true, force: true });
      await this.cleanup();
    }
  }
  async compact(source: string): Promise<{ generation: number; count: number; file: string; sha256: string }> {
    const workDir = path.join(this.dir, ".verify-work-" + randomUUID());
    await mkdir(workDir, { mode: 0o700 });
    try {
      const runs = await this.buildRuns(source, workDir);
      const file = "archive-" + randomUUID() + ".jsonl";
      const tmp = path.join(this.dir, "." + file + ".tmp");
      const count = await this.reduceRuns(workDir, runs, tmp);
      if (!runs.length) {
        const empty = await open(tmp, "wx", 0o600);
        try { await empty.sync(); } finally { await empty.close(); }
      }
      const handle = await open(tmp, "r");
      const hash = createHash("sha256");
      try {
        const buf = Buffer.alloc(this.readBytes);
        while (true) { const {bytesRead}=await handle.read(buf,0,buf.length,null); if(!bytesRead) break; hash.update(buf.subarray(0,bytesRead)); }
      } finally { await handle.close(); }
      await rename(tmp, path.join(this.dir,file));
      // Persist the segment directory entry before publishing a manifest that references it.
      const segmentDir = await open(this.dir,constants.O_RDONLY);
      try { await segmentDir.sync(); } finally { await segmentDir.close(); }
      const prior = JSON.parse(await readFile(path.join(this.dir,"manifest.json"),"utf8")) as {generation:number};
      const next = { version: 1, generation: prior.generation + 1, file, count, sha256: hash.digest("hex") };
      const manifestTmp = path.join(this.dir,".manifest-" + randomUUID() + ".tmp");
      await writeFile(manifestTmp, JSON.stringify(next), { flag:"wx", mode:0o600 });
      const mh = await open(manifestTmp,"r"); try { await mh.sync(); } finally { await mh.close(); }
      this.options.fault?.("beforeManifestRename");
      await rename(manifestTmp,path.join(this.dir,"manifest.json"));
      const dh = await open(this.dir,constants.O_RDONLY); try { await dh.sync(); } finally { await dh.close(); }
      return { generation: next.generation, count, file, sha256: next.sha256 };
    } finally {
      await rm(workDir, { recursive: true, force: true });
      await this.cleanup();
    }
  }
  private async hashFile(file: string): Promise<string> {
    const h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const hash = createHash("sha256");
    try {
      const buf = Buffer.alloc(this.readBytes);
      while (true) {
        const { bytesRead } = await h.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        hash.update(buf.subarray(0, bytesRead));
      }
    } finally { await h.close(); }
    return hash.digest("hex");
  }
  private async copyVerifiedFile(source: string, destination: string, expectedSha: string): Promise<void> {
    const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    let output;
    const hash = createHash("sha256");
    try {
      if (!(await input.stat()).isFile()) throw new Error("backup_source_not_regular_file");
      output = await open(destination, "wx", 0o600);
      const buf = Buffer.alloc(this.readBytes);
      while (true) {
        const { bytesRead } = await input.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        const chunk = buf.subarray(0, bytesRead);
        hash.update(chunk);
        await output.writeFile(chunk);
      }
      if (hash.digest("hex") !== expectedSha) throw new Error("backup_digest_mismatch");
      await output.sync();
    } catch (error) {
      await output?.close().catch(() => undefined);
      output = undefined;
      await rm(destination, { force: true });
      throw error;
    } finally {
      await input.close();
      if (output) await output.close();
    }
  }
  async createBackup(backupDir: string): Promise<void> {
    const manifestPath = path.join(this.dir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { file?: string };
    if (typeof manifest.file !== "string" || path.basename(manifest.file) !== manifest.file)
      throw new Error("archive_generation_missing");
    await mkdir(backupDir, { recursive: true });
    const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as { sha256?: string; count?: number };
    if (typeof parsed.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(parsed.sha256) || !Number.isSafeInteger(parsed.count))
      throw new Error("archive_manifest_invalid");
    await this.copyVerifiedFile(path.join(this.dir, manifest.file), path.join(backupDir, manifest.file), parsed.sha256);
    if (await this.verify(path.join(backupDir, manifest.file)) !== parsed.count)
      throw new Error("backup_count_mismatch");
    await writeFile(path.join(backupDir, "manifest.json"), await readFile(manifestPath), { flag: "wx", mode: 0o600 });
    for (const file of [manifest.file, "manifest.json"]) {
      const h = await open(path.join(backupDir, file), "r+");
      try { await h.sync(); } finally { await h.close(); }
    }
    const d = await open(backupDir, constants.O_RDONLY);
    try { await d.sync(); } finally { await d.close(); }
  }
  async verifyBackup(backupDir: string): Promise<{ version: 1; generation: number; file: string; count: number; sha256: string }> {
    const raw = JSON.parse(await readFile(path.join(backupDir, "manifest.json"), "utf8")) as Record<string, unknown>;
    if (raw.version !== 1 || !Number.isSafeInteger(raw.generation) || typeof raw.file !== "string" ||
      path.basename(raw.file) !== raw.file || !Number.isSafeInteger(raw.count) ||
      typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256))
      throw new Error("backup_manifest_invalid");
    const file = path.join(backupDir, raw.file);
    if (await this.hashFile(file) !== raw.sha256) throw new Error("backup_digest_mismatch");
    const count = await this.verify(file);
    if (count !== raw.count) throw new Error("backup_count_mismatch");
    return raw as { version: 1; generation: number; file: string; count: number; sha256: string };
  }
  async restoreBackup(backupDir: string, anchor: { generation: number; segmentSha256: string }): Promise<{ generation: number; count: number; file: string }> {
    const backup = await this.verifyBackup(backupDir);
    if (backup.generation < anchor.generation ||
      (backup.generation === anchor.generation && backup.sha256 !== anchor.segmentSha256))
      throw new Error("restore_generation_rollback_rejected");
    const file = "restored-" + randomUUID() + ".jsonl";
    const destination = path.join(this.dir, file);
    await this.copyVerifiedFile(path.join(backupDir, backup.file), destination, backup.sha256);
    if (await this.verify(destination) !== backup.count) {
      await rm(destination, { force: true });
      throw new Error("backup_count_mismatch");
    }
    const d = await open(this.dir, constants.O_RDONLY);
    try { await d.sync(); } finally { await d.close(); }
    const next = { ...backup, file };
    const temp = path.join(this.dir, ".restore-manifest-" + randomUUID() + ".tmp");
    await writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    const mh = await open(temp, "r+");
    try { await mh.sync(); } finally { await mh.close(); }
    await rename(temp, path.join(this.dir, "manifest.json"));
    const manifestDir = await open(this.dir, constants.O_RDONLY);
    try { await manifestDir.sync(); } finally { await manifestDir.close(); }
    anchor.generation = next.generation;
    anchor.segmentSha256 = next.sha256;
    return { generation: next.generation, count: next.count, file };
  }
  async lookup(file: string, txId: string): Promise<Receipt | undefined> {
    for await (const bytes of this.readLines(path.join(this.dir,file))) {
      const value = JSON.parse(bytes.toString("utf8")) as Receipt;
      if (!valid(value)) throw new Error("archive_receipt_invalid");
      if (value.txId === txId) return value;
    }
    return undefined;
  }
}

const receipt = (txId: string, n = 0): Receipt => ({ txId, actorId:"actor", fingerprint:"fp-"+n,
  endpoint:"/api/reconcile", method:"POST", baseRevision:n, committedAt:"2026-12-12T00:00:00.000Z", outcome:"committed-"+n });
async function fixture(options: Options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(),"re-stream-"));
  const source = path.join(dir,"source.jsonl");
  await writeFile(path.join(dir,"manifest.json"),JSON.stringify({version:1,generation:0}));
  return { dir, source, archive:new BoundedStreamingArchive(dir,options), close:()=>rm(dir,{recursive:true,force:true}) };
}

test("BRSA-01: verification checks exact duplicate IDs using bounded chunks and merge fan-in", async () => {
  const f=await fixture({chunkRecords:7,fanIn:3,readBytes:97});
  try {
    const h=await open(f.source,"wx");
    try { for(let i=0;i<503;i++) await h.write(line(receipt("receipt-"+String(i).padStart(4,"0"),i))); await h.sync(); }
    finally { await h.close(); }
    assert.equal(await f.archive.verify(f.source),503);
    const stats=f.archive.stats();
    assert.ok(stats.maxBufferedRecords<=7);
    assert.ok(stats.maxOpenReaders<=3);
    assert.ok(stats.maxRetainedRunPaths<=3);
    assert.ok(stats.maxReadBytes<=97);
  } finally { await f.close(); }
});


test("BRSA-11: run-path retention stays bounded when the archive creates many sorted runs", async () => {
  const f=await fixture({chunkRecords:1,fanIn:3,readBytes:113});
  try {
    const h=await open(f.source,"wx");
    try { for(let i=0;i<257;i++) await h.write(line(receipt("many-"+String(i).padStart(4,"0"),i))); await h.sync(); }
    finally { await h.close(); }
    assert.equal(await f.archive.verify(f.source),257);
    const stats=f.archive.stats();
    assert.ok(stats.maxBufferedRecords<=1);
    assert.ok(stats.maxOpenReaders<=3);
    assert.ok(stats.maxRetainedRunPaths<=3);
    assert.ok(stats.maxReadBytes<=113);
  } finally { await f.close(); }
});

test("BRSA-02: exact historical lookup survives sorted compaction and restart", async () => {
  const f=await fixture({chunkRecords:5,fanIn:2});
  try {
    const h=await open(f.source,"wx");
    try { for(let i=99;i>=0;i--) await h.write(line(receipt("id-"+i,i))); await h.sync(); }
    finally { await h.close(); }
    const result=await f.archive.compact(f.source);
    const restarted=new BoundedStreamingArchive(f.dir,{chunkRecords:4,fanIn:2});
    assert.equal((await restarted.lookup(result.file,"id-37"))?.txId,"id-37");
    assert.equal(await restarted.lookup(result.file,"absent"),undefined);
    assert.equal(result.count,100);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,1);
  } finally { await f.close(); }
});

test("BRSA-03: duplicate transaction identity fails closed without publishing a generation", async () => {
  const f=await fixture({chunkRecords:2,fanIn:2});
  try {
    await writeFile(f.source,Buffer.concat([line(receipt("dup",1)),line(receipt("other",2)),line(receipt("dup",3))]));
    await assert.rejects(f.archive.compact(f.source),/duplicate_receipt_id/);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,0);
  } finally { await f.close(); }
});

test("BRSA-04: interrupted final write leaves manifest generation unchanged", async () => {
  const f=await fixture({chunkRecords:1,fault:p=>{if(p==="duringFinalWrite") throw new Error("injected_enospc");}});
  try {
    await writeFile(f.source,Buffer.concat([line(receipt("one")),line(receipt("two"))]));
    await assert.rejects(f.archive.compact(f.source),/injected_enospc/);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,0);
  } finally { await f.close(); }
});

test("BRSA-05: manifest publication failure preserves prior committed generation", async () => {
  const f=await fixture({fault:p=>{if(p==="beforeManifestRename") throw new Error("manifest_publish_failed");}});
  try {
    await writeFile(f.source,line(receipt("one")));
    await assert.rejects(f.archive.compact(f.source),/manifest_publish_failed/);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,0);
  } finally { await f.close(); }
});

test("BRSA-06: oversized and truncated records fail closed without publishing", async () => {
  const f=await fixture({maxLineBytes:256,readBytes:31});
  try {
    await writeFile(f.source,Buffer.alloc(300,65));
    await assert.rejects(f.archive.verify(f.source),/archive_record_oversized/);
    await writeFile(f.source,Buffer.from('{"txId":"truncated"'));
    await assert.rejects(f.archive.compact(f.source),/archive_receipt_invalid|archive_record_invalid_json/);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,0);
  } finally { await f.close(); }
});

test("BRSA-07: empty archives compact to a valid empty generation", async () => {
  const f=await fixture();
  try {
    await writeFile(f.source,Buffer.alloc(0));
    const result=await f.archive.compact(f.source);
    assert.equal(result.count,0);
    assert.equal((await f.archive.lookup(result.file,"missing")),undefined);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,1);
  } finally { await f.close(); }
});

test("BRSA-08: backup includes the committed segment and verifies its digest and exact receipt count", async () => {
  const f=await fixture({chunkRecords:3,fanIn:2});
  const backup=path.join(f.dir,"backup-copy");
  try {
    await writeFile(f.source,Buffer.concat([line(receipt("backup-a",1)),line(receipt("backup-b",2))]));
    await f.archive.compact(f.source);
    await f.archive.createBackup(backup);
    const verified=await f.archive.verifyBackup(backup);
    assert.equal(verified.count,2);
    assert.equal((await f.archive.lookup(verified.file,"backup-b"))?.txId,"backup-b");
    await writeFile(path.join(backup,verified.file),"corrupted");
    await assert.rejects(f.archive.verifyBackup(backup),/backup_digest_mismatch/);
  } finally { await f.close(); }
});

test("BRSA-09: restore rejects an older generation using an external monotonic anchor", async () => {
  const f=await fixture({chunkRecords:2,fanIn:2});
  const backup=path.join(f.dir,"backup-stale");
  try {
    await writeFile(f.source,line(receipt("older",1)));
    const old=await f.archive.compact(f.source);
    await f.archive.createBackup(backup);
    const anchor={generation:old.generation+1,segmentSha256:"f".repeat(64)};
    await assert.rejects(f.archive.restoreBackup(backup,anchor),/restore_generation_rollback_rejected/);
    assert.equal(JSON.parse(await readFile(path.join(f.dir,"manifest.json"),"utf8")).generation,old.generation);
  } finally { await f.close(); }
});

test("BRSA-10: restore verifies backup before publishing and keeps exact receipt lookup", async () => {
  const f=await fixture({chunkRecords:2,fanIn:2});
  const backup=path.join(f.dir,"backup-valid");
  try {
    await writeFile(f.source,Buffer.concat([line(receipt("restore-a",1)),line(receipt("restore-b",2))]));
    const generation=await f.archive.compact(f.source);
    await f.archive.createBackup(backup);
    const anchor={generation:generation.generation,segmentSha256:generation.sha256};
    const restored=await f.archive.restoreBackup(backup,anchor);
    assert.equal(restored.generation,generation.generation);
    assert.equal((await f.archive.lookup(restored.file,"restore-a"))?.txId,"restore-a");
    assert.equal(anchor.segmentSha256,generation.sha256);
  } finally { await f.close(); }
});
