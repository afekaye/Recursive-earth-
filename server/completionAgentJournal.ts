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
import {
  assertCompletionTaskInvariant,
  type CompletionAgentStore,
  type CompletionTask,
  type CompletionTaskEvent,
} from './completionAgent';

const FORMAT_VERSION = 1;
const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
const MAX_EVENTS = 100_000;

interface JournalEnvelope {
  format_version: number;
  journal_revision: number;
  previous_snapshot_sha256: string | null;
  tasks: Record<string, CompletionTask>;
  idempotency_index: Record<string, string>;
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
  ) {
    super(message);
    this.name = 'CompletionJournalError';
  }
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Journal value cannot be canonically serialized');
    return encoded;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Journal contains a non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
  }
  throw new Error('Journal contains an unsupported value');
}

function digest(value: unknown): string {
  return crypto.createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateEvent(event: CompletionTaskEvent): void {
  const allowedTypes = new Set(['created', 'leased', 'lease_renewed', 'checkpoint_saved', 'succeeded', 'failed']);
  if (!event || !event.event_id || !event.task_id || !event.actor || !allowedTypes.has(event.event_type)) {
    throw new CompletionJournalError('Journal event identity is incomplete', 'CORRUPT');
  }
  if (!Number.isInteger(event.task_revision) || event.task_revision < 0) {
    throw new CompletionJournalError('Journal event revision is invalid', 'CORRUPT');
  }
  if (!Number.isFinite(Date.parse(event.occurred_at))) {
    throw new CompletionJournalError('Journal event timestamp is invalid', 'CORRUPT');
  }
  if (!/^[a-f0-9]{64}$/i.test(event.details_digest)) {
    throw new CompletionJournalError('Journal event digest is invalid', 'CORRUPT');
  }
}

function validateEnvelope(value: unknown): JournalEnvelope {
  if (!isRecord(value) || value.format_version !== FORMAT_VERSION ||
      !Number.isSafeInteger(value.journal_revision) || (value.journal_revision as number) < 0 ||
      !(value.previous_snapshot_sha256 === null ||
        (typeof value.previous_snapshot_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.previous_snapshot_sha256))) ||
      !isRecord(value.tasks) || !isRecord(value.idempotency_index) || !Array.isArray(value.events) ||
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
    if (previous === undefined ? event.event_type !== 'created' || event.task_revision !== 0
      : event.task_revision !== previous + 1) {
      throw new CompletionJournalError('Task event revisions are not contiguous', 'CORRUPT');
    }
    latestRevision.set(event.task_id, event.task_revision);
  }
  for (const [taskId, task] of Object.entries(body.tasks)) {
    if (latestRevision.get(taskId) !== task.revision) {
      throw new CompletionJournalError('Task state has no matching latest event', 'CORRUPT');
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

  constructor(journalPath: string, io: typeof fs = fs) {
    this.io = io;
    this.journalPath = path.resolve(journalPath);
    this.lockPath = `${this.journalPath}.lock`;
  }


  /**
   * Read-only discovery of possible abandoned snapshot temp files.
   *
   * This never deletes, renames, truncates, or opens candidate contents. If a lock
   * exists, discovery is suppressed because a writer may still be active or the
   * lock may require Owner-reviewed recovery. A candidate is advisory only: a
   * caller must re-check writer/lock state and obtain explicit Owner authorization
   * before any future cleanup operation.
   */
  inspectOrphanTempFiles(options: OrphanTempInspectionOptions = {}): OrphanTempCandidate[] {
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

  private empty(): JournalEnvelope {');
    const pattern = new RegExp(`^${escapedPrefix}([0-9]+)\\.([a-f0-9]{24})/**
 * Development-only durable snapshot adapter for the Recursive Earth completion agent.
 *
 * Each task mutation and its event are committed in one checksummed snapshot rename.
 * This adapter intentionally does not integrate with RecursiveEarthStore backups,
 * production routes, Supabase, or any worker process.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertCompletionTaskInvariant,
  type CompletionAgentStore,
  type CompletionTask,
  type CompletionTaskEvent,
} from './completionAgent';

const FORMAT_VERSION = 1;
const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
const MAX_EVENTS = 100_000;

interface JournalEnvelope {
  format_version: number;
  journal_revision: number;
  previous_snapshot_sha256: string | null;
  tasks: Record<string, CompletionTask>;
  idempotency_index: Record<string, string>;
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
  ) {
    super(message);
    this.name = 'CompletionJournalError';
  }
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Journal value cannot be canonically serialized');
    return encoded;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Journal contains a non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
  }
  throw new Error('Journal contains an unsupported value');
}

function digest(value: unknown): string {
  return crypto.createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateEvent(event: CompletionTaskEvent): void {
  const allowedTypes = new Set(['created', 'leased', 'lease_renewed', 'checkpoint_saved', 'succeeded', 'failed']);
  if (!event || !event.event_id || !event.task_id || !event.actor || !allowedTypes.has(event.event_type)) {
    throw new CompletionJournalError('Journal event identity is incomplete', 'CORRUPT');
  }
  if (!Number.isInteger(event.task_revision) || event.task_revision < 0) {
    throw new CompletionJournalError('Journal event revision is invalid', 'CORRUPT');
  }
  if (!Number.isFinite(Date.parse(event.occurred_at))) {
    throw new CompletionJournalError('Journal event timestamp is invalid', 'CORRUPT');
  }
  if (!/^[a-f0-9]{64}$/i.test(event.details_digest)) {
    throw new CompletionJournalError('Journal event digest is invalid', 'CORRUPT');
  }
}

function validateEnvelope(value: unknown): JournalEnvelope {
  if (!isRecord(value) || value.format_version !== FORMAT_VERSION ||
      !Number.isSafeInteger(value.journal_revision) || (value.journal_revision as number) < 0 ||
      !(value.previous_snapshot_sha256 === null ||
        (typeof value.previous_snapshot_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.previous_snapshot_sha256))) ||
      !isRecord(value.tasks) || !isRecord(value.idempotency_index) || !Array.isArray(value.events) ||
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
    if (previous === undefined ? event.event_type !== 'created' || event.task_revision !== 0
      : event.task_revision !== previous + 1) {
      throw new CompletionJournalError('Task event revisions are not contiguous', 'CORRUPT');
    }
    latestRevision.set(event.task_id, event.task_revision);
  }
  for (const [taskId, task] of Object.entries(body.tasks)) {
    if (latestRevision.get(taskId) !== task.revision) {
      throw new CompletionJournalError('Task state has no matching latest event', 'CORRUPT');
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

  constructor(journalPath: string, io: typeof fs = fs) {
    this.io = io;
    this.journalPath = path.resolve(journalPath);
    this.lockPath = `${this.journalPath}.lock`;
  }

);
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
        if (!pattern.test(entry.name)) continue;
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
      events: [],
    });
  }

  private read(): JournalEnvelope {
    let raw: string;
    try {
      const stat = this.io.statSync(this.journalPath);
      if (!stat.isFile() || stat.size > MAX_JOURNAL_BYTES) {
        throw new CompletionJournalError('Journal file exceeds the supported size or is not a file', 'LIMIT');
      }
      raw = this.io.readFileSync(this.journalPath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return this.empty();
      if (error instanceof CompletionJournalError) throw error;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CompletionJournalError('Journal JSON is corrupt; evidence was preserved', 'CORRUPT');
    }
    return validateEnvelope(parsed);
  }

  private acquireLock(): string {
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
    const serialized = JSON.stringify(next);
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

  private transact<T>(operation: (current: JournalEnvelope) => { next?: JournalEnvelope; result: T }): T {
    const token = this.acquireLock();
    let result!: T;
    let operationError: unknown;
    try {
      const current = this.read();
      const outcome = operation(current);
      result = outcome.result;
      if (outcome.next) this.write(outcome.next);
    } catch (error) {
      operationError = error;
    }
    try {
      this.releaseLock(token);
    } catch (error) {
      if (!operationError) operationError = error;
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
      if (!task.task_id || task.task_id.length > 256 || ['__proto__', 'constructor', 'prototype'].includes(task.task_id) ||
          !task.idempotency_key || task.idempotency_key.length > 256 ||
          ['__proto__', 'constructor', 'prototype'].includes(task.idempotency_key)) {
        throw new CompletionJournalError('Task and idempotency identifiers are invalid', 'INVALID');
      }
      if (Object.hasOwn(current.idempotency_index, task.idempotency_key)) {
        const prior = current.tasks[current.idempotency_index[task.idempotency_key]];
        if (!prior || prior.payload_digest !== task.payload_digest || prior.task_type !== task.task_type) {
          throw new CompletionJournalError('Idempotency key was reused with a different task payload', 'CONFLICT');
        }
        return { result: 'duplicate' as const };
      }
      try { assertCompletionTaskInvariant(task); } catch (error) {
        throw new CompletionJournalError(error instanceof Error ? error.message : 'Invalid task', 'INVALID');
      }
      if (task.status !== 'queued' || task.revision !== 0 || task.lease !== null ||
          current.tasks[task.task_id] || event.task_id !== task.task_id ||
          event.task_revision !== 0 || event.event_type !== 'created') {
        throw new CompletionJournalError('New task or creation event violates journal invariants', 'INVALID');
      }
      validateEvent(event);
      if (current.events.some((existing) => existing.event_id === event.event_id)) {
        throw new CompletionJournalError('Event ID already exists', 'INVALID');
      }
      const body: SnapshotBody = {
        format_version: FORMAT_VERSION,
        journal_revision: current.journal_revision + 1,
        previous_snapshot_sha256: current.snapshot_sha256,
        tasks: { ...current.tasks, [task.task_id]: task },
        idempotency_index: { ...current.idempotency_index, [task.idempotency_key]: task.task_id },
        events: [...current.events, event],
      };
      return { next: makeEnvelope(body), result: 'created' as const };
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
        events: [...current.events, event],
      };
      return { next: makeEnvelope(body), result: 'committed' as const };
    });
  }
}
