/**
 * Development-only durable snapshot adapter for the Recursive Earth completion agent.
 *
 * Each task mutation and its event are committed in one checksummed snapshot rename.
 * This adapter intentionally does not integrate with RecursiveEarthStore backups,
 * production routes, Supabase, or any worker process.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NativeReceiptDirectoryCapability, NativeReceiptFileCapability } from './receiptArchive/nativeCapability.ts';
import {
  assertCompletionTaskInvariant,
  type CompletionAgentStore,
  type CompletionTask,
  type CompletionTaskEvent,
  type CompletionOwnerApprovalVerifier,
  assertCompletionIdentifier,
} from './completionAgent';

const FORMAT_VERSION = 2;
const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
const MAX_EVENTS = 100_000;

interface JournalEnvelope {
  format_version: number;
  journal_revision: number;
  previous_snapshot_sha256: string | null;
  tasks: Record<string, CompletionTask>;
  idempotency_index: Record<string, string>;
  /** SHA-256(step-up reference) -> the unique owner_approved event that consumed it. */
  consumed_step_up_references: Record<string, string>;
  events: CompletionTaskEvent[];
  snapshot_sha256: string;
}

type SnapshotBody = Omit<JournalEnvelope, 'snapshot_sha256'>;

export interface OrphanTempInspectionOptions {
  /** Minimum file age before a temp file is reported. Defaults to 24 hours. */
  minimumAgeMs?: number;
  /** Maximum reported candidates. Defaults to 100. */
  maximumCandidates?: number;
}

export interface OrphanTempCandidate {
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  ageMs: number;
}

export class CompletionJournalError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'BUSY'
      | 'CORRUPT'
      | 'CONFLICT'
      | 'INVALID'
      | 'LIMIT'
      | 'COMMIT_UNCERTAIN'
      | 'LOCK_RELEASE_FAILED'
      | 'TRANSACTION_AND_LOCK_RELEASE_FAILED',
    readonly failureDetails?: { primaryError: unknown; lockReleaseError: unknown }
  ) {
    super(message);
    this.name = 'CompletionJournalError';
  }
}

// Canonical JSON v1: UTF-8 JSON strings, finite ECMAScript numbers (JSON
// number rendering; -0 normalizes to 0), arrays in index order, and object keys
// sorted by JavaScript UTF-16 code-unit order. Unicode is preserved verbatim;
// identifiers are not silently normalized. Only plain data objects are accepted.
const MAX_CANONICAL_DEPTH = 64;
const MAX_CANONICAL_NODES = 250_000;

function canonical(value: unknown): string {
  let nodes = 0;
  let bytes = 0;
  const seen = new WeakSet<object>();
  const append = (parts: string[], part: string): void => {
    bytes += Buffer.byteLength(part, 'utf8');
    if (bytes > MAX_JOURNAL_BYTES) throw new Error('Canonical journal encoding exceeds the byte limit');
    parts.push(part);
  };
  const encode = (item: unknown, depth: number): string => {
    nodes += 1;
    if (nodes > MAX_CANONICAL_NODES || depth > MAX_CANONICAL_DEPTH) {
      throw new Error('Canonical journal structure exceeds depth or node limits');
    }
    if (item === null || typeof item === 'string' || typeof item === 'boolean') {
      const encoded = JSON.stringify(item);
      if (encoded === undefined) throw new Error('Journal value cannot be canonically serialized');
      bytes += Buffer.byteLength(encoded, 'utf8');
      if (bytes > MAX_JOURNAL_BYTES) throw new Error('Canonical journal encoding exceeds the byte limit');
      return encoded;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('Journal contains a non-finite number');
      const encoded = JSON.stringify(item);
      bytes += Buffer.byteLength(encoded, 'utf8');
      if (bytes > MAX_JOURNAL_BYTES) throw new Error('Canonical journal encoding exceeds the byte limit');
      return encoded;
    }
    if (typeof item !== 'object') throw new Error('Journal contains an unsupported value');
    if (seen.has(item)) throw new Error('Journal contains a cycle');
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        if (Object.getPrototypeOf(item) !== Array.prototype ||
            Reflect.ownKeys(item).some((key) => typeof key === 'symbol') ||
            Object.getOwnPropertyNames(item).length !== item.length + 1) {
          throw new Error('Journal arrays must be dense plain arrays without extra properties');
        }
        const parts: string[] = [];
        append(parts, '[');
        for (let index = 0; index < item.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
          if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
            throw new Error('Journal arrays cannot contain holes or accessors');
          }
          if (index > 0) append(parts, ',');
          parts.push(encode(descriptor.value, depth + 1));
        }
        append(parts, ']');
        return parts.join('');
      }
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error('Journal objects must use a plain or null prototype');
      }
      const ownKeys = Reflect.ownKeys(item);
      if (ownKeys.some((key) => typeof key === 'symbol')) {
        throw new Error('Journal objects cannot contain symbol keys');
      }
      const keys = (ownKeys as string[]).sort();
      const parts: string[] = [];
      append(parts, '{');
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          throw new Error('Journal objects cannot contain accessors or non-enumerable properties');
        }
        if (index > 0) append(parts, ',');
        const encodedKey = JSON.stringify(key);
        append(parts, encodedKey);
        append(parts, ':');
        parts.push(encode(descriptor.value, depth + 1));
      }
      append(parts, '}');
      return parts.join('');
    } finally {
      seen.delete(item);
    }
  };
  return encode(value, 0);
}
function digest(value: unknown): string {
  return crypto.createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateEvent(event: CompletionTaskEvent): void {
  const allowedTypes = new Set(['created', 'leased', 'lease_renewed', 'checkpoint_saved', 'owner_approved', 'succeeded', 'failed']);
  if (!event || !allowedTypes.has(event.event_type)) {
    throw new CompletionJournalError('Journal event identity or actor is invalid', 'CORRUPT');
  }
  try {
    assertCompletionIdentifier(event.event_id, 'event_id', 256);
    assertCompletionIdentifier(event.task_id, 'event.task_id', 256);
    assertCompletionIdentifier(event.actor, 'event.actor', 128);
  } catch {
    throw new CompletionJournalError('Journal event identity or actor is invalid', 'CORRUPT');
  }
  if (!Number.isInteger(event.task_revision) || event.task_revision < 0) {
    throw new CompletionJournalError('Journal event revision is invalid', 'CORRUPT');
  }
  if (typeof event.occurred_at !== 'string' || !Number.isFinite(Date.parse(event.occurred_at))) {
    throw new CompletionJournalError('Journal event timestamp is invalid', 'CORRUPT');
  }
  if (typeof event.details_digest !== 'string' || !/^[a-f0-9]{64}$/i.test(event.details_digest)) {
    throw new CompletionJournalError('Journal event digest is invalid', 'CORRUPT');
  }
}

function validateEnvelope(value: unknown): JournalEnvelope {
  if (!isRecord(value) || value.format_version !== FORMAT_VERSION ||
      !Number.isSafeInteger(value.journal_revision) || (value.journal_revision as number) < 0 ||
      !(value.previous_snapshot_sha256 === null ||
        (typeof value.previous_snapshot_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.previous_snapshot_sha256))) ||
      !isRecord(value.tasks) || !isRecord(value.idempotency_index) ||
      !isRecord(value.consumed_step_up_references) || !Array.isArray(value.events) ||
      typeof value.snapshot_sha256 !== 'string' ||
      (value.journal_revision as number) !== (value.events as unknown[]).length ||
      ((value.journal_revision as number) === 0 ? value.previous_snapshot_sha256 !== null : value.previous_snapshot_sha256 === null)) {
    throw new CompletionJournalError('Journal envelope shape or version is invalid', 'CORRUPT');
  }

  const body: SnapshotBody = {
    format_version: value.format_version as number,
    journal_revision: value.journal_revision as number,
    previous_snapshot_sha256: value.previous_snapshot_sha256 as string | null,
    tasks: value.tasks as Record<string, CompletionTask>,
    idempotency_index: value.idempotency_index as Record<string, string>,
    consumed_step_up_references: value.consumed_step_up_references as Record<string, string>,
    events: value.events as CompletionTaskEvent[],
  };
  if (digest(body) !== value.snapshot_sha256) {
    throw new CompletionJournalError('Journal snapshot checksum mismatch', 'CORRUPT');
  }
  if (body.events.length > MAX_EVENTS) {
    throw new CompletionJournalError('Journal event limit exceeded', 'LIMIT');
  }

  const expectedIndex: Record<string, string> = Object.create(null) as Record<string, string>;
  const latestRevision = new Map<string, number>();
  const latestEventAt = new Map<string, number>();
  const latestEventType = new Map<string, CompletionTaskEvent['event_type']>();
  const seenEvents = new Set<string>();
  for (const [taskId, task] of Object.entries(body.tasks)) {
    try {
      assertCompletionTaskInvariant(task);
    } catch (error) {
      throw new CompletionJournalError(
        `Invalid task ${taskId}: ${error instanceof Error ? error.message : 'unknown error'}`,
        'CORRUPT'
      );
    }
    if (task.task_id !== taskId || Object.hasOwn(expectedIndex, task.idempotency_key)) {
      throw new CompletionJournalError('Task identity or idempotency index is inconsistent', 'CORRUPT');
    }
    expectedIndex[task.idempotency_key] = taskId;
  }
  if (canonical(expectedIndex) !== canonical(body.idempotency_index)) {
    throw new CompletionJournalError('Journal idempotency index mismatch', 'CORRUPT');
  }
  for (const event of body.events) {
    validateEvent(event);
    if (seenEvents.has(event.event_id) || !Object.hasOwn(body.tasks, event.task_id)) {
      throw new CompletionJournalError('Duplicate event ID or event without task', 'CORRUPT');
    }
    seenEvents.add(event.event_id);
    const previous = latestRevision.get(event.task_id);
    const previousType = latestEventType.get(event.task_id);
    if (previous === undefined ? event.event_type !== 'created' || event.task_revision !== 0
      : event.task_revision !== previous + 1 || event.event_type === 'created') {
      throw new CompletionJournalError('Task event revisions or creation ordering are invalid', 'CORRUPT');
    }
    if (previousType !== undefined) {
      const allowedNext: Record<CompletionTaskEvent['event_type'], CompletionTaskEvent['event_type'][]> = {
        created: ['leased'],
        leased: ['leased', 'lease_renewed', 'checkpoint_saved', 'succeeded', 'failed'],
        lease_renewed: ['leased', 'lease_renewed', 'checkpoint_saved', 'succeeded', 'failed'],
        checkpoint_saved: ['leased', 'lease_renewed', 'checkpoint_saved', 'owner_approved', 'succeeded', 'failed'],
        owner_approved: ['succeeded', 'failed'],
        succeeded: [],
        failed: [],
      };
      if (!allowedNext[previousType].includes(event.event_type)) {
        throw new CompletionJournalError('Task event sequence contains an invalid lifecycle transition', 'CORRUPT');
      }
    }
    const occurredAt = Date.parse(event.occurred_at);
    const previousAt = latestEventAt.get(event.task_id);
    if (previousAt !== undefined && occurredAt < previousAt) {
      throw new CompletionJournalError('Task event timestamps move backwards', 'CORRUPT');
    }
    if (previous === undefined && event.occurred_at !== body.tasks[event.task_id].created_at) {
      throw new CompletionJournalError('Creation event timestamp does not match task creation', 'CORRUPT');
    }
    latestEventAt.set(event.task_id, occurredAt);
    latestRevision.set(event.task_id, event.task_revision);
    latestEventType.set(event.task_id, event.event_type);
  }
  const ownerApprovalEventIds = new Set(body.events.filter(event => event.event_type === 'owner_approved').map(event => event.event_id));
  const consumedApprovalEventIds = new Set<string>();
  for (const [referenceDigest, eventId] of Object.entries(body.consumed_step_up_references)) {
    if (!/^[a-f0-9]{64}$/.test(referenceDigest) || typeof eventId !== 'string' ||
        !ownerApprovalEventIds.has(eventId) || consumedApprovalEventIds.has(eventId)) {
      throw new CompletionJournalError('Consumed step-up reference ledger is inconsistent', 'CORRUPT');
    }
    consumedApprovalEventIds.add(eventId);
  }
  if (consumedApprovalEventIds.size !== ownerApprovalEventIds.size) {
    throw new CompletionJournalError('Every Owner approval event must have exactly one consumed step-up reference', 'CORRUPT');
  }

  const finalStatusByEvent: Record<CompletionTaskEvent['event_type'], CompletionTask['status']> = {
    created: 'queued',
    leased: 'leased',
    lease_renewed: 'leased',
    checkpoint_saved: 'leased',
    owner_approved: 'leased',
    succeeded: 'succeeded',
    failed: 'failed',
  };
  for (const [taskId, task] of Object.entries(body.tasks)) {
    if (latestRevision.get(taskId) !== task.revision) {
      throw new CompletionJournalError('Task state has no matching latest event', 'CORRUPT');
    }
    if (latestEventAt.get(taskId) !== Date.parse(task.updated_at)) {
      throw new CompletionJournalError('Latest event timestamp does not match task state', 'CORRUPT');
    }
    const finalEventType = latestEventType.get(taskId);
    if (!finalEventType || finalStatusByEvent[finalEventType] !== task.status) {
      throw new CompletionJournalError('Final task status does not match its latest lifecycle event', 'CORRUPT');
    }
  }
  return value as unknown as JournalEnvelope;
}

function makeEnvelope(body: SnapshotBody): JournalEnvelope {
  return { ...body, snapshot_sha256: digest(body) };
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}

/**
 * File-backed adapter for development/test environments on local filesystems.
 * Lock files are never reclaimed automatically: a crash may require Owner-reviewed
 * removal after verifying the recorded token and that no writer remains.
 */
export class FileCompletionAgentJournal implements CompletionAgentStore {
  private readonly journalPath: string;
  private readonly lockPath: string;
  private readonly io: typeof fs;
  private readonly verifyOwnerApproval?: CompletionOwnerApprovalVerifier;
  private readonly nativeDirectory?: NativeReceiptDirectoryCapability;
  private readonly journalName: string;
  private nativeLockHeld = false;

  constructor(
    journalPath: string,
    io: typeof fs = fs,
    verifyOwnerApproval?: CompletionOwnerApprovalVerifier,
    nativeDirectory?: NativeReceiptDirectoryCapability,
  ) {
    this.io = io;
    this.verifyOwnerApproval = verifyOwnerApproval;
    this.journalPath = path.resolve(journalPath);
    this.lockPath = `${this.journalPath}.lock`;
    this.journalName = path.basename(this.journalPath);
    this.nativeDirectory = nativeDirectory;
    if (nativeDirectory) {
      if (!this.journalName || this.journalName === '.' || this.journalName === '..' ||
          this.journalName.includes('/') || this.journalName.length > 255) {
        throw new CompletionJournalError('Native journal name must be a bounded single path component', 'INVALID');
      }
      try { nativeDirectory.assertPrivate(); } catch {
        throw new CompletionJournalError('Native journal directory must be service-private and descriptor-pinned', 'INVALID');
      }
    }
  }

  /**
   * Read-only discovery of possible abandoned snapshot temp files.
   *
   * This never deletes, renames, truncates, or opens candidate contents. If a lock
   * exists, discovery is suppressed because a writer may still be active or the
   * lock may require Owner-reviewed recovery. Results are advisory only.
   */
  inspectOrphanTempFiles(options: OrphanTempInspectionOptions = {}): OrphanTempCandidate[] {
    // Persistent native lock inodes are never unlinked. This adapter suppresses
    // automatic orphan discovery in native mode until a separate Owner-reviewed
    // inventory protocol can distinguish an idle persistent lock safely.
    if (this.nativeDirectory) return [];
    const minimumAgeMs = options.minimumAgeMs ?? 24 * 60 * 60 * 1000;
    const maximumCandidates = options.maximumCandidates ?? 100;
    if (!Number.isSafeInteger(minimumAgeMs) || minimumAgeMs < 60 * 60 * 1000 ||
        !Number.isSafeInteger(maximumCandidates) || maximumCandidates < 1 || maximumCandidates > 100) {
      throw new CompletionJournalError('Orphan-temp inspection bounds are invalid', 'INVALID');
    }
    if (this.io.existsSync(this.lockPath)) return [];

    const directoryPath = path.dirname(this.journalPath);
    const prefix = path.basename(this.journalPath) + '.tmp.';
    const now = Date.now();
    const candidates: OrphanTempCandidate[] = [];
    const directory = this.io.opendirSync(directoryPath);
    let inspected = 0;
    try {
      for (;;) {
        const entry = directory.readSync();
        if (entry === null) break;
        inspected += 1;
        if (inspected > 4096) {
          throw new CompletionJournalError('Orphan-temp directory scan exceeded its 4096-entry bound', 'LIMIT');
        }
        if (!entry.name.startsWith(prefix)) continue;
        const suffix = entry.name.slice(prefix.length);
        const separator = suffix.indexOf('.');
        if (separator <= 0 || separator !== suffix.lastIndexOf('.') ||
            !/^[0-9]+$/.test(suffix.slice(0, separator)) ||
            !/^[a-f0-9]{24}$/.test(suffix.slice(separator + 1))) continue;
        const candidatePath = path.join(directoryPath, entry.name);
        let stat: fs.Stats;
        try { stat = this.io.lstatSync(candidatePath); } catch { continue; }
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const ageMs = now - stat.mtimeMs;
        if (ageMs < minimumAgeMs) continue;
        candidates.push({
          path: candidatePath,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          ageMs,
        });
        if (candidates.length > maximumCandidates) {
          throw new CompletionJournalError('Orphan-temp candidate count exceeded its configured bound', 'LIMIT');
        }
      }
    } finally {
      directory.closeSync();
    }
    return candidates.sort((a, b) => b.ageMs - a.ageMs);
  }

  private empty(): JournalEnvelope {
    return makeEnvelope({
      format_version: FORMAT_VERSION,
      journal_revision: 0,
      previous_snapshot_sha256: null,
      tasks: {},
      idempotency_index: {},
      consumed_step_up_references: {},
      events: [],
    });
  }

  private read(): JournalEnvelope {
    if (this.nativeDirectory) return this.readNative();
    let raw: string;
    let fd: number | null = null;
    try {
      // Open once, then inspect and read that same descriptor. A path-level
      // stat followed by readFile(path) can validate one inode and read another.
      fd = this.io.openSync(this.journalPath, 'r');
      const stat = this.io.fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_JOURNAL_BYTES) {
        throw new CompletionJournalError('Journal file exceeds the supported size or is not a file', 'LIMIT');
      }

      // Enforce the limit while reading as well: the file can grow after fstat.
      // The extra byte distinguishes an exactly-at-limit file from an oversized one.
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      while (totalBytes <= MAX_JOURNAL_BYTES) {
        const remaining = MAX_JOURNAL_BYTES + 1 - totalBytes;
        if (remaining <= 0) break;
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, remaining));
        const bytesRead = this.io.readSync(fd, chunk, 0, chunk.length, totalBytes);
        if (bytesRead === 0) break;
        chunks.push(chunk.subarray(0, bytesRead));
        totalBytes += bytesRead;
        if (totalBytes > MAX_JOURNAL_BYTES) {
          throw new CompletionJournalError('Journal file grew beyond the supported size while being read', 'LIMIT');
        }
      }
      raw = Buffer.concat(chunks, totalBytes).toString('utf8');
    } catch (error) {
      if (isNotFound(error)) return this.empty();
      if (error instanceof CompletionJournalError) throw error;
      throw error;
    } finally {
      if (fd !== null) this.io.closeSync(fd);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CompletionJournalError('Journal JSON is corrupt; evidence was preserved', 'CORRUPT');
    }
    return validateEnvelope(parsed);
  }

  private readNative(): JournalEnvelope {
    const directory = this.nativeDirectory;
    if (!directory) throw new CompletionJournalError('Native journal directory is unavailable', 'INVALID');
    let file: NativeReceiptFileCapability | null = null;
    let raw: string;
    try {
      file = directory.openRead(this.journalName);
      directory.assertEntryIdentity(this.journalName, file);
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      while (totalBytes <= MAX_JOURNAL_BYTES) {
        const chunk = file.read(Math.min(64 * 1024, MAX_JOURNAL_BYTES + 1 - totalBytes));
        if (chunk.length === 0) break;
        totalBytes += chunk.length;
        if (totalBytes > MAX_JOURNAL_BYTES) {
          throw new CompletionJournalError('Journal file exceeds the supported size while being read', 'LIMIT');
        }
        chunks.push(chunk);
      }
      file.assertUnchanged();
      directory.assertEntryIdentity(this.journalName, file);
      raw = Buffer.concat(chunks, totalBytes).toString('utf8');
    } catch (error) {
      if (isNotFound(error)) return this.empty();
      if (error instanceof CompletionJournalError) throw error;
      throw error;
    } finally {
      if (file) file.close();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CompletionJournalError('Journal JSON is corrupt; evidence was preserved', 'CORRUPT');
    }
    return validateEnvelope(parsed);
  }

  private assertNativeLockHeld(): void {
    if (!this.nativeDirectory || !this.nativeLockHeld) {
      throw new CompletionJournalError('Native directory-inode journal lock is not held', 'LOCK_RELEASE_FAILED');
    }
    try { this.nativeDirectory.assertLocked(); } catch {
      throw new CompletionJournalError('Native directory-inode journal lock was lost before publication', 'LOCK_RELEASE_FAILED');
    }
  }

  private writeNative(next: JournalEnvelope): void {
    const directory = this.nativeDirectory;
    if (!directory) throw new CompletionJournalError('Native journal directory is unavailable', 'INVALID');
    const serialized = canonical(next);
    const bytes = Buffer.from(serialized, 'utf8');
    if (bytes.length > MAX_JOURNAL_BYTES) {
      throw new CompletionJournalError('Journal snapshot size limit exceeded', 'LIMIT');
    }
    const tempName = `${this.journalName}.tmp.${process.pid}.${crypto.randomBytes(12).toString('hex')}`;
    let staged: NativeReceiptFileCapability | null = null;
    try {
      this.assertNativeLockHeld();
      staged = directory.createExclusive(tempName, 0o600);
      let offset = 0;
      while (offset < bytes.length) {
        const written = staged.write(bytes.subarray(offset));
        if (written <= 0) throw new Error('Native journal snapshot write made no progress');
        offset += written;
      }
      staged.sync();
      this.assertNativeLockHeld();
      try {
        // Keep the staged file descriptor open across publication. The native
        // helper verifies the source name still identifies this pinned inode.
        directory.publishFileBetween(tempName, staged, directory, this.journalName, false);
      } catch (error) {
        throw new CompletionJournalError(
          `Descriptor-bound journal publication outcome is uncertain: ${error instanceof Error ? error.message : 'unknown error'}`,
          'COMMIT_UNCERTAIN'
        );
      }
      try {
        staged.close();
        staged = null;
      } catch (error) {
        throw new CompletionJournalError(
          `Journal was published but staged descriptor close failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          'COMMIT_UNCERTAIN'
        );
      }
    } catch (error) {
      if (staged) {
        try { staged.close(); } catch { /* preserve the primary error and staged evidence */ }
      }
      // Do not unlink a staged name after a separate identity check. An uncertain
      // temp is preserved for bounded Owner-reviewed inspection.
      throw error;
    }

    let directorySyncError: unknown = null;
    try {
      directory.sync();
    } catch (error) {
      directorySyncError = error;
    }

    let persisted: JournalEnvelope;
    try {
      persisted = this.readNative();
    } catch (error) {
      throw new CompletionJournalError(
        `Snapshot was published through the retained directory, but read-back failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        'COMMIT_UNCERTAIN'
      );
    }
    if (persisted.journal_revision !== next.journal_revision ||
        persisted.snapshot_sha256 !== next.snapshot_sha256) {
      throw new CompletionJournalError('Native journal post-publication reconciliation did not match expected revision', 'COMMIT_UNCERTAIN');
    }
    try {
      this.assertNativeLockHeld();
    } catch {
      throw new CompletionJournalError('Native journal lock identity changed during publication; commit outcome requires reconciliation', 'COMMIT_UNCERTAIN');
    }
    if (directorySyncError) {
      throw new CompletionJournalError(
        'Native journal snapshot is readable after publication, but directory sync failed; retry idempotently to reconcile durability',
        'COMMIT_UNCERTAIN'
      );
    }
  }

  private acquireLock(): string {
    if (this.nativeDirectory) {
      this.nativeDirectory.lockExclusive();
      this.nativeLockHeld = true;
      return 'native-directory-inode-flock';
    }
    this.io.mkdirSync(path.dirname(this.journalPath), { recursive: true });
    const token = crypto.randomBytes(32).toString('hex');
    let fd: number;
    try {
      fd = this.io.openSync(this.lockPath, 'wx', 0o600);
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') {
        throw new CompletionJournalError('Journal is locked; automatic stale-lock reclamation is disabled', 'BUSY');
      }
      throw error;
    }
    try {
      const record = Buffer.from(JSON.stringify({
        token,
        pid: process.pid,
        created_at: new Date().toISOString(),
      }));
      let offset = 0;
      while (offset < record.length) {
        const written = this.io.writeSync(fd, record, offset, record.length - offset);
        if (written <= 0) throw new Error('Journal lock write made no progress');
        offset += written;
      }
      this.io.fsyncSync(fd);
    } catch (error) {
      try { this.io.closeSync(fd); } catch { /* retain original failure */ }
      try { this.io.unlinkSync(this.lockPath); } catch { /* fail closed on next acquisition */ }
      throw error;
    }
    this.io.closeSync(fd);
    return token;
  }

  private releaseLock(token: string): void {
    if (this.nativeDirectory) {
      if (!this.nativeLockHeld) {
        throw new CompletionJournalError('Native journal directory lock is not held', 'LOCK_RELEASE_FAILED');
      }
      try {
        this.nativeDirectory.unlock();
        this.nativeLockHeld = false;
        return;
      } catch (error) {
        throw new CompletionJournalError(
          `Unable to release native directory-inode journal lock: ${error instanceof Error ? error.message : 'unknown error'}`,
          'LOCK_RELEASE_FAILED'
        );
      }
    }
    try {
      const record = JSON.parse(this.io.readFileSync(this.lockPath, 'utf8')) as { token?: string };
      if (record.token !== token) {
        throw new CompletionJournalError('Journal lock ownership changed unexpectedly', 'LOCK_RELEASE_FAILED');
      }
      this.io.unlinkSync(this.lockPath);
    } catch (error) {
      if (error instanceof CompletionJournalError) throw error;
      throw new CompletionJournalError(
        `Unable to safely release journal lock: ${error instanceof Error ? error.message : 'unknown error'}`,
        'LOCK_RELEASE_FAILED'
      );
    }
  }

  private write(next: JournalEnvelope): void {
    if (this.nativeDirectory) return this.writeNative(next);
    // Persist the exact canonical representation used for the snapshot digest.
    const serialized = canonical(next);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_JOURNAL_BYTES) {
      throw new CompletionJournalError('Journal snapshot size limit exceeded', 'LIMIT');
    }
    const directory = path.dirname(this.journalPath);
    const tempPath = `${this.journalPath}.tmp.${process.pid}.${crypto.randomBytes(12).toString('hex')}`;
    let fd: number | null = null;
    try {
      fd = this.io.openSync(tempPath, 'wx', 0o600);
      const bytes = Buffer.from(serialized, 'utf8');
      let offset = 0;
      while (offset < bytes.length) {
        const written = this.io.writeSync(fd, bytes, offset, bytes.length - offset);
        if (written <= 0) throw new Error('Journal snapshot write made no progress');
        offset += written;
      }
      this.io.fsyncSync(fd);
      this.io.closeSync(fd);
      fd = null;
      this.io.renameSync(tempPath, this.journalPath);
    } catch (error) {
      if (fd !== null) {
        try { this.io.closeSync(fd); } catch { /* retain original failure */ }
      }
      try { if (this.io.existsSync(tempPath)) this.io.unlinkSync(tempPath); } catch { /* preserve evidence */ }
      throw error;
    }

    // Rename may already have committed. Reopen and validate before interpreting
    // directory-fsync failure; never report a confirmed commit on that failure.
    let directorySyncError: unknown = null;
    let dirFd: number | null = null;
    try {
      dirFd = this.io.openSync(directory, 'r');
      this.io.fsyncSync(dirFd);
    } catch (error) {
      directorySyncError = error;
    } finally {
      if (dirFd !== null) {
        try { this.io.closeSync(dirFd); } catch (error) { directorySyncError ??= error; }
      }
    }

    let persisted: JournalEnvelope;
    try {
      persisted = this.read();
    } catch (error) {
      throw new CompletionJournalError(
        `Snapshot was renamed, but post-rename read-back failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        'COMMIT_UNCERTAIN'
      );
    }
    if (persisted.journal_revision !== next.journal_revision ||
        persisted.snapshot_sha256 !== next.snapshot_sha256) {
      throw new CompletionJournalError('Post-rename journal reconciliation did not match expected revision', 'COMMIT_UNCERTAIN');
    }
    if (directorySyncError) {
      throw new CompletionJournalError(
        'Journal snapshot is readable after rename, but directory fsync failed; retry idempotently to reconcile durability',
        'COMMIT_UNCERTAIN'
      );
    }
  }

  private async transact<T>(operation: (current: JournalEnvelope) => { next?: JournalEnvelope; result: T } | Promise<{ next?: JournalEnvelope; result: T }>): Promise<T> {
    const token = this.acquireLock();
    let result!: T;
    let operationError: unknown;
    try {
      const current = this.read();
      const outcome = await operation(current);
      result = outcome.result;
      if (outcome.next) this.write(outcome.next);
    } catch (error) {
      operationError = error;
    }
    // A post-rename uncertain commit must retain the exclusive lock. The
    // authoritative path may contain the new generation, but durability or
    // read-back could not be established. Releasing here would let a later
    // writer build on an outcome that has not been reconciled. The retained
    // lock is an intentional fail-closed recovery fence; stale-lock recovery
    // remains a separately authenticated Owner operation.
    if (operationError instanceof CompletionJournalError && operationError.code === 'COMMIT_UNCERTAIN') {
      throw operationError;
    }

    try {
      this.releaseLock(token);
    } catch (releaseError) {
      if (!operationError) throw releaseError;
      const primaryCode = operationError instanceof CompletionJournalError
        ? operationError.code
        : 'UNCLASSIFIED';
      const releaseCode = releaseError instanceof CompletionJournalError
        ? releaseError.code
        : 'UNCLASSIFIED';
      throw new CompletionJournalError(
        `Journal operation failed (${primaryCode}), and lock release also failed (${releaseCode}); both outcomes require operator review`,
        'TRANSACTION_AND_LOCK_RELEASE_FAILED',
        { primaryError: operationError, lockReleaseError: releaseError }
      );
    }
    if (operationError) throw operationError;
    return result;
  }

  async getTask(taskId: string): Promise<CompletionTask | null> {
    const tasks = this.read().tasks;
    return Object.hasOwn(tasks, taskId) ? tasks[taskId] : null;
  }

  async getByIdempotencyKey(key: string): Promise<CompletionTask | null> {
    const snapshot = this.read();
    const taskId = Object.hasOwn(snapshot.idempotency_index, key) ? snapshot.idempotency_index[key] : undefined;
    return taskId ? snapshot.tasks[taskId] ?? null : null;
  }

  async listRunnable(limit: number): Promise<CompletionTask[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new CompletionJournalError('Runnable task limit must be between 1 and 500', 'INVALID');
    }
    return Object.values(this.read().tasks)
      .filter((task) => task.status === 'queued' ||
        (task.status === 'leased' && task.lease !== null &&
          Date.parse(task.lease.expires_at) <= Date.now()))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit);
  }

  async createIfAbsent(task: CompletionTask, event: CompletionTaskEvent): Promise<'created' | 'duplicate'> {
    return this.transact((current) => {
      // Inspect descriptors before reading candidate fields: getters, toJSON hooks,
      // custom prototypes and other non-JSON values must never influence a commit.
      try {
        canonical({ task, event });
      } catch (error) {
        throw new CompletionJournalError(
          `Task or event is not valid canonical JSON data: ${error instanceof Error ? error.message : 'unknown error'}`,
          'INVALID'
        );
      }
      // Validate the complete candidate before consulting the idempotency index.
      // A duplicate key must never turn malformed or approval-bearing input into a
      // successful replay response.
      if (!task || typeof task.task_id !== 'string' ||
          typeof task.idempotency_key !== 'string' ||
          ['__proto__', 'constructor', 'prototype'].includes(task.task_id) ||
          ['__proto__', 'constructor', 'prototype'].includes(task.idempotency_key)) {
        throw new CompletionJournalError('Task and idempotency identifiers are invalid', 'INVALID');
      }
      try { assertCompletionTaskInvariant(task); } catch (error) {
        throw new CompletionJournalError(error instanceof Error ? error.message : 'Invalid task', 'INVALID');
      }
      if (task.status !== 'queued' || task.revision !== 0 || task.lease !== null ||
          task.owner_approval_reference !== null ||
          event.task_id !== task.task_id || event.task_revision !== 0 || event.event_type !== 'created') {
        throw new CompletionJournalError(
          'New task must be queued, unleased, unapproved, and paired with its creation event',
          'INVALID'
        );
      }
      validateEvent(event);
      if (event.occurred_at !== task.created_at) {
        throw new CompletionJournalError('Creation event timestamp must match task creation', 'INVALID');
      }

      if (Object.hasOwn(current.idempotency_index, task.idempotency_key)) {
        const prior = current.tasks[current.idempotency_index[task.idempotency_key]];
        // These are all task-defining and security-relevant fields currently
        // represented by the v1 task schema. A future schema must extend this
        // identity comparison whenever it adds execution scope or policy fields.
        if (!prior || prior.payload_digest !== task.payload_digest ||
            prior.task_type !== task.task_type ||
            prior.max_attempts !== task.max_attempts ||
            prior.owner_approval_required !== task.owner_approval_required ||
            prior.owner_approval_reference !== task.owner_approval_reference) {
          throw new CompletionJournalError(
            'Idempotency key was reused with a different task or approval policy',
            'CONFLICT'
          );
        }
        return { result: 'duplicate' as const };
      }
      if (Object.hasOwn(current.tasks, task.task_id)) {
        throw new CompletionJournalError('Task ID is already assigned to a different idempotency request', 'CONFLICT');
      }
      if (current.events.some((existing) => existing.event_id === event.event_id)) {
        throw new CompletionJournalError('Event ID already exists', 'INVALID');
      }
      const body: SnapshotBody = {
        format_version: FORMAT_VERSION,
        journal_revision: current.journal_revision + 1,
        previous_snapshot_sha256: current.snapshot_sha256,
        tasks: { ...current.tasks, [task.task_id]: task },
        idempotency_index: { ...current.idempotency_index, [task.idempotency_key]: task.task_id },
        consumed_step_up_references: current.consumed_step_up_references,
        events: [...current.events, event],
      };
      return { next: makeEnvelope(body), result: 'created' as const };
    });
  }

  /**
   * Development-journal Owner approval transition. Authority is supplied only by
   * the injected verifier; request fields and worker commit() cannot set approval.
   * This adapter is not a production approval endpoint or authority ledger.
   */
  async commitOwnerApproval(
    taskId: string,
    expectedRevision: number,
    proof: unknown,
    eventId: string,
  ): Promise<'committed' | 'conflict'> {
    const verifier = this.verifyOwnerApproval;
    if (!verifier) {
      throw new CompletionJournalError('Owner approval verifier is not configured; refusing approval', 'INVALID');
    }
    return this.transact(async (current) => {
      const existing = current.tasks[taskId];
      if (!existing || existing.revision !== expectedRevision) return { result: 'conflict' as const };
      if (existing.status !== 'leased' || !existing.lease || !existing.checkpoint ||
          !existing.owner_approval_required || existing.owner_approval_reference !== null) {
        throw new CompletionJournalError('Task is not eligible for a new Owner approval', 'INVALID');
      }
      let verified;
      try {
        verified = await verifier(proof, existing);
      } catch {
        throw new CompletionJournalError('Owner approval proof verification failed', 'INVALID');
      }
      if (!verified) {
        throw new CompletionJournalError('Owner approval proof was not verified', 'INVALID');
      }
      try {
        assertCompletionIdentifier(eventId, 'event_id', 256);
        assertCompletionIdentifier(verified.approval_reference, 'approval_reference', 256);
        assertCompletionIdentifier(verified.actor_id, 'owner_actor_id', 128);
        assertCompletionIdentifier(verified.session_reference, 'owner_session_reference', 256);
        assertCompletionIdentifier(verified.step_up_reference, 'step_up_reference', 256);
        assertCompletionIdentifier(verified.policy_version, 'approval_policy_version', 128);
      } catch (error) {
        throw new CompletionJournalError(error instanceof Error ? error.message : 'Invalid Owner approval evidence', 'INVALID');
      }
      const verifiedAt = Date.parse(verified.verified_at);
      const stepUpReferenceDigest = digest({ step_up_reference: verified.step_up_reference });
      if (Object.hasOwn(current.consumed_step_up_references, stepUpReferenceDigest) ||
          verified.task_id !== taskId || verified.task_type !== existing.task_type ||
          verified.payload_digest !== existing.payload_digest || verified.task_revision !== expectedRevision ||
          verified.action !== 'approve' || !Number.isFinite(verifiedAt) ||
          verifiedAt < Date.parse(existing.updated_at) || verifiedAt >= Date.parse(existing.lease.expires_at) ||
          Object.values(current.tasks).some(task => task.owner_approval_reference === verified.approval_reference) ||
          current.events.some(event => event.event_id === eventId)) {
        throw new CompletionJournalError('Owner approval evidence is stale, reused, or bound to a different task revision', 'CONFLICT');
      }
      const nextTask: CompletionTask = {
        ...existing,
        owner_approval_reference: verified.approval_reference,
        revision: expectedRevision + 1,
        updated_at: verified.verified_at,
      };
      try { assertCompletionTaskInvariant(nextTask); } catch (error) {
        throw new CompletionJournalError(error instanceof Error ? error.message : 'Invalid approved task', 'INVALID');
      }
      const event: CompletionTaskEvent = {
        event_id: eventId,
        task_id: taskId,
        task_revision: nextTask.revision,
        event_type: 'owner_approved',
        actor: verified.actor_id,
        occurred_at: verified.verified_at,
        details_digest: digest({
          approval_reference: verified.approval_reference,
          actor_id: verified.actor_id,
          session_reference: verified.session_reference,
          step_up_reference_digest: stepUpReferenceDigest,
          policy_version: verified.policy_version,
          task_id: verified.task_id,
          task_type: verified.task_type,
          payload_digest: verified.payload_digest,
          task_revision: verified.task_revision,
          action: verified.action,
          verified_at: verified.verified_at,
        }),
      };
      validateEvent(event);
      const body: SnapshotBody = {
        format_version: FORMAT_VERSION,
        journal_revision: current.journal_revision + 1,
        previous_snapshot_sha256: current.snapshot_sha256,
        tasks: { ...current.tasks, [taskId]: nextTask },
        idempotency_index: current.idempotency_index,
        consumed_step_up_references: {
          ...current.consumed_step_up_references,
          [stepUpReferenceDigest]: eventId,
        },
        events: [...current.events, event],
      };
      return { next: makeEnvelope(body), result: 'committed' as const };
    });
  }

  async commit(
    taskId: string,
    expectedRevision: number,
    nextTask: CompletionTask,
    event: CompletionTaskEvent
  ): Promise<'committed' | 'conflict'> {
    return this.transact((current) => {
      const existing = current.tasks[taskId];
      if (!existing || existing.revision !== expectedRevision) return { result: 'conflict' as const };
      try { assertCompletionTaskInvariant(nextTask); } catch (error) {
        throw new CompletionJournalError(error instanceof Error ? error.message : 'Invalid task', 'INVALID');
      }
      if (nextTask.task_id !== taskId || nextTask.idempotency_key !== existing.idempotency_key ||
          nextTask.task_type !== existing.task_type || nextTask.payload_digest !== existing.payload_digest ||
          nextTask.created_at !== existing.created_at ||
          nextTask.owner_approval_required !== existing.owner_approval_required ||
          nextTask.owner_approval_reference !== existing.owner_approval_reference ||
          nextTask.revision !== expectedRevision + 1 || event.task_id !== taskId ||
          event.task_revision !== nextTask.revision || event.event_type === 'created' ||
          current.events.some((item) => item.event_id === event.event_id)) {
        throw new CompletionJournalError('Task update or event violates compare-and-swap invariants', 'INVALID');
      }
      validateEvent(event);
      if (event.occurred_at !== nextTask.updated_at) {
        throw new CompletionJournalError('Event timestamp must match the task transition timestamp', 'INVALID');
      }
      // The adapter is a trust boundary too: callers may invoke commit() without
      // using the pure transition helpers, so enforce transition monotonicity here.
      if (Date.parse(nextTask.updated_at) < Date.parse(existing.updated_at)) {
        throw new CompletionJournalError('Task update timestamp cannot move backwards', 'INVALID');
      }
      const sameCheckpoint = canonical(nextTask.checkpoint) === canonical(existing.checkpoint);
      const sameLease = (a: CompletionTask['lease'], b: CompletionTask['lease']) =>
        canonical(a) === canonical(b);
      const leaseWithinBounds = (lease: CompletionTask['lease'], at: string): boolean => {
        if (!lease) return false;
        const acquired = Date.parse(lease.acquired_at);
        const expires = Date.parse(lease.expires_at);
        const operationTime = Date.parse(at);
        return Number.isFinite(acquired) && Number.isFinite(expires) && Number.isFinite(operationTime) &&
          expires > operationTime && expires - operationTime <= 15 * 60 * 1000;
      };
      switch (event.event_type) {
        case 'leased': {
          const reclaimingExpiredLease = existing.status === 'leased' && existing.lease !== null &&
            Date.parse(existing.lease.expires_at) <= Date.parse(nextTask.updated_at);
          if (!(existing.status === 'queued' || reclaimingExpiredLease) ||
              nextTask.status !== 'leased' || nextTask.attempt !== existing.attempt + 1 ||
              !nextTask.lease || nextTask.lease.acquired_at !== nextTask.updated_at ||
              !leaseWithinBounds(nextTask.lease, nextTask.updated_at) || !sameCheckpoint) {
            throw new CompletionJournalError('Lease claim violates task transition invariants', 'INVALID');
          }
          break;
        }
        case 'lease_renewed':
          if (existing.status !== 'leased' || nextTask.status !== 'leased' ||
              nextTask.attempt !== existing.attempt || !existing.lease || !nextTask.lease ||
              existing.lease.owner !== nextTask.lease.owner ||
              existing.lease.token !== nextTask.lease.token ||
              existing.lease.acquired_at !== nextTask.lease.acquired_at ||
              !leaseWithinBounds(existing.lease, nextTask.updated_at) ||
              !leaseWithinBounds(nextTask.lease, nextTask.updated_at) ||
              Date.parse(nextTask.lease.expires_at) <= Date.parse(existing.lease.expires_at) ||
              !sameCheckpoint) {
            throw new CompletionJournalError('Lease renewal violates ownership or monotonicity invariants', 'INVALID');
          }
          break;
        case 'checkpoint_saved':
          if (existing.status !== 'leased' || nextTask.status !== 'leased' ||
              nextTask.attempt !== existing.attempt || !sameLease(existing.lease, nextTask.lease) ||
              !leaseWithinBounds(existing.lease, nextTask.updated_at) ||
              !nextTask.checkpoint ||
              nextTask.checkpoint.sequence !== (existing.checkpoint?.sequence ?? 0) + 1 ||
              nextTask.checkpoint.created_at !== nextTask.updated_at) {
            throw new CompletionJournalError('Checkpoint update violates lease or sequence invariants', 'INVALID');
          }
          break;
        case 'succeeded':
        case 'failed':
          if (existing.status !== 'leased' || nextTask.attempt !== existing.attempt ||
              nextTask.lease !== null || !existing.lease ||
              Date.parse(nextTask.updated_at) >= Date.parse(existing.lease.expires_at) || !sameCheckpoint) {
            throw new CompletionJournalError('Terminal transition violates task lifecycle invariants', 'INVALID');
          }
          break;
        default:
          throw new CompletionJournalError('Unsupported worker task transition', 'INVALID');
      }
      const expectedStatus: Record<string, CompletionTask['status']> = {
        leased: 'leased', lease_renewed: 'leased', checkpoint_saved: 'leased',
        succeeded: 'succeeded', failed: 'failed',
      };
      if (expectedStatus[event.event_type] !== nextTask.status) {
        throw new CompletionJournalError('Event type does not match the resulting task status', 'INVALID');
      }
      const body: SnapshotBody = {
        format_version: FORMAT_VERSION,
        journal_revision: current.journal_revision + 1,
        previous_snapshot_sha256: current.snapshot_sha256,
        tasks: { ...current.tasks, [taskId]: nextTask },
        idempotency_index: current.idempotency_index,
        consumed_step_up_references: current.consumed_step_up_references,
        events: [...current.events, event],
      };
      return { next: makeEnvelope(body), result: 'committed' as const };
    });
  }
}