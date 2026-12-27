import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './receiptArchive/nativeCapability.ts';

const JOURNAL_NAME = 're-store-transaction.json';
const JOURNAL_V2_NAME = 're-store-transaction-v2.json';
const V2_STAGE_PREFIX = '.re-store-v2-stage-';
const V2_TOMBSTONE_PREFIX = '.re-tombstone-v2-';
const V2_RECEIPT_PREFIX = '.re-store-v2-receipt-';
const FORMAT_VERSION = 1;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 64 * 1024;

interface SharedWriterFenceState { depth: number; readDepth: number; poisoned: boolean; }
const sharedWriterFenceStates = new WeakMap<object, SharedWriterFenceState>();
function getSharedWriterFenceState(directory: object): SharedWriterFenceState {
  let state = sharedWriterFenceStates.get(directory);
  if (!state) {
    state = { depth: 0, readDepth: 0, poisoned: false };
    sharedWriterFenceStates.set(directory, state);
  }
  return state;
}

function lockExclusiveWithRetry(directory: NativeReceiptDirectoryCapability, timeoutMs = 30_000): void {
  const waitCell = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      directory.lockExclusive();
      return;
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'EBUSY') throw error;
      if (Date.now() >= deadline) {
        throw new NativeStoreTransactionError('Timed out waiting for the shared native writer fence', 'LOCKED', { cause: error });
      }
      Atomics.wait(waitCell, 0, 0, 5);
    }
  }
}

function releaseSharedWriterFence(directory: NativeReceiptDirectoryCapability, state: SharedWriterFenceState): void {
  try {
    directory.assertLocked();
    directory.unlock();
  } catch (error) {
    state.poisoned = true;
    throw error;
  }
}

export type NativeStoreTransactionPhase =
  | 'after_intent_durable'
  | 'after_target_published'
  | 'after_targets_synced'
  | 'after_journal_removed'
  | 'after_journal_unlinked_before_sync'
  | 'after_remove_tombstone_moved'
  | 'after_remove_tombstone_unlinked'
  | 'after_remove_receipt_staged';

export interface NativeStoreTransactionEntry {
  name: string;
  bytes: Buffer;
  /** Optional compare-and-swap guard. null means the target must be absent. */
  expectedCurrentSha256?: string | null;
}

export interface NativeStoreTransactionPrecondition {
  /** Descriptor-relative file whose exact digest (or absence) must still hold under the coordinator lock. */
  name: string;
  expectedSha256: string | null;
}

export interface NativeStoreTransactionRemoval {
  name: string;
  expected: NativeReceiptEntryMetadata;
}

interface JournalEntry {
  name: string;
  stage_name: string;
  sha256: string;
  byte_length: number;
}

interface TransactionJournal {
  format_version: number;
  transaction_id: string;
  created_at: string;
  entries: JournalEntry[];
  journal_sha256: string;
}

interface V2ExactIdentity {
  identity_version: 3;
  type: 'file' | 'directory';
  dev64: string;
  ino64: string;
  size64: string;
  mode: number;
  mtime_sec64: string;
  mtime_nsec: number;
  ctime_sec64: string;
  ctime_nsec: number;
}

type V2Operation =
  | { kind: 'publish'; name: string; stage_name: string; sha256: string; byte_length: number }
  | { kind: 'remove'; name: string; tombstone_name: string; receipt_name: string; expected: V2ExactIdentity };

interface V2JournalBody {
  format_version: 2;
  transaction_id: string;
  created_at: string;
  operations: V2Operation[];
}
interface V2Journal extends V2JournalBody { journal_sha256: string; }

function exactIdentity(entry: NativeReceiptEntryMetadata): V2ExactIdentity {
  if (entry.identityVersion !== 3 || (entry.type !== 'file' && entry.type !== 'directory') ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      typeof entry.size64 !== 'bigint' || typeof entry.mtimeSec64 !== 'bigint' ||
      typeof entry.ctimeSec64 !== 'bigint' || entry.dev64 < 0n || entry.ino64 < 0n ||
      entry.size64 < 0n || !Number.isInteger(entry.mode) ||
      !Number.isInteger(entry.mtimeNsec) || entry.mtimeNsec < 0 || entry.mtimeNsec >= 1_000_000_000 ||
      !Number.isInteger(entry.ctimeNsec) || entry.ctimeNsec < 0 || entry.ctimeNsec >= 1_000_000_000) {
    throw new NativeStoreTransactionError('Deletion-capable transaction requires exact native identity v3', 'CORRUPT');
  }
  return {
    identity_version: 3,
    type: entry.type,
    dev64: entry.dev64.toString(),
    ino64: entry.ino64.toString(),
    size64: entry.size64.toString(),
    mode: entry.mode,
    mtime_sec64: entry.mtimeSec64.toString(),
    mtime_nsec: entry.mtimeNsec,
    ctime_sec64: entry.ctimeSec64.toString(),
    ctime_nsec: entry.ctimeNsec,
  };
}

function validateV2Identity(value: unknown): V2ExactIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeStoreTransactionError('Transaction removal identity is malformed', 'CORRUPT');
  }
  const item = value as Partial<V2ExactIdentity>;
  const unsigned = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v);
  const signed = (v: unknown) => typeof v === 'string' && /^(0|-?[1-9][0-9]*)$/.test(v);
  if (item.identity_version !== 3 || (item.type !== 'file' && item.type !== 'directory') ||
      !unsigned(item.dev64) || !unsigned(item.ino64) || !unsigned(item.size64) ||
      !signed(item.mtime_sec64) || !signed(item.ctime_sec64) || !Number.isInteger(item.mode) ||
      !Number.isInteger(item.mtime_nsec) || (item.mtime_nsec as number) < 0 ||
      (item.mtime_nsec as number) >= 1_000_000_000 ||
      !Number.isInteger(item.ctime_nsec) || (item.ctime_nsec as number) < 0 ||
      (item.ctime_nsec as number) >= 1_000_000_000) {
    throw new NativeStoreTransactionError('Transaction removal identity fields are invalid', 'CORRUPT');
  }
  return item as V2ExactIdentity;
}

function assertV2Identity(actual: NativeReceiptEntryMetadata, expected: V2ExactIdentity, afterRename: boolean): void {
  const ctimeSec = actual.ctimeSec64;
  const expectedCtimeSec = BigInt(expected.ctime_sec64);
  const ctimeValid = afterRename
    ? ctimeSec > expectedCtimeSec || (ctimeSec === expectedCtimeSec && actual.ctimeNsec >= expected.ctime_nsec)
    : ctimeSec === expectedCtimeSec && actual.ctimeNsec === expected.ctime_nsec;
  if (actual.identityVersion !== 3 || actual.type !== expected.type ||
      actual.dev64 !== BigInt(expected.dev64) || actual.ino64 !== BigInt(expected.ino64) ||
      actual.mode !== expected.mode ||
      (!afterRename || expected.type === 'file') &&
        (actual.size64 !== BigInt(expected.size64) || actual.mtimeSec64 !== BigInt(expected.mtime_sec64) ||
          actual.mtimeNsec !== expected.mtime_nsec) ||
      !ctimeValid) {
    throw new NativeStoreTransactionError('Pinned removal target no longer matches its exact transaction identity', 'UNCERTAIN');
  }
}

function validateV2Journal(value: unknown): V2Journal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeStoreTransactionError('Deletion-capable transaction journal is not an object', 'CORRUPT');
  }
  const item = value as Partial<V2Journal>;
  if (item.format_version !== 2 || typeof item.transaction_id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(item.transaction_id) ||
      typeof item.created_at !== 'string' || !Number.isFinite(Date.parse(item.created_at)) ||
      !Array.isArray(item.operations) || item.operations.length < 1 || item.operations.length > 8) {
    throw new NativeStoreTransactionError('Deletion-capable transaction journal header is invalid', 'CORRUPT');
  }
  const { journal_sha256, ...body } = item;
  if (typeof journal_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(journal_sha256) ||
      sha256(Buffer.from(JSON.stringify(body), 'utf8')) !== journal_sha256) {
    throw new NativeStoreTransactionError('Deletion-capable transaction journal digest is invalid', 'CORRUPT');
  }
  const names = new Set<string>();
  const artifacts = new Set<string>([JOURNAL_NAME, JOURNAL_V2_NAME]);
  for (const [index, operation] of item.operations.entries()) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      throw new NativeStoreTransactionError('Transaction operation is invalid', 'CORRUPT');
    }
    assertComponent(operation.name);
    if (names.has(operation.name) || operation.name === JOURNAL_NAME || operation.name === JOURNAL_V2_NAME ||
        operation.name.startsWith('.re-store-stage-') ||
        operation.name.startsWith(V2_STAGE_PREFIX) || operation.name.startsWith(V2_TOMBSTONE_PREFIX) ||
        operation.name.startsWith(V2_RECEIPT_PREFIX)) {
      throw new NativeStoreTransactionError('Transaction target names are duplicated or reserved', 'CORRUPT');
    }
    names.add(operation.name);
    if (operation.kind === 'publish') {
      assertComponent(operation.stage_name);
      if (operation.stage_name !== `${V2_STAGE_PREFIX}${item.transaction_id}-${index}` ||
          typeof operation.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(operation.sha256) ||
          !Number.isSafeInteger(operation.byte_length) || operation.byte_length < 0 ||
          operation.byte_length > MAX_FILE_BYTES || artifacts.has(operation.stage_name)) {
        throw new NativeStoreTransactionError('Transaction publish operation is malformed', 'CORRUPT');
      }
      artifacts.add(operation.stage_name);
    } else if (operation.kind === 'remove') {
      assertComponent(operation.tombstone_name);
      assertComponent(operation.receipt_name);
      if (operation.tombstone_name !== `${V2_TOMBSTONE_PREFIX}${item.transaction_id}-${index}` ||
          operation.receipt_name !== `${V2_RECEIPT_PREFIX}${item.transaction_id}-${index}` ||
          artifacts.has(operation.tombstone_name) || artifacts.has(operation.receipt_name)) {
        throw new NativeStoreTransactionError('Transaction removal artifacts are malformed', 'CORRUPT');
      }
      validateV2Identity(operation.expected);
      artifacts.add(operation.tombstone_name);
      artifacts.add(operation.receipt_name);
    } else {
      throw new NativeStoreTransactionError('Transaction operation kind is unknown', 'CORRUPT');
    }
  }
  return item as V2Journal;
}

function encodeV2Canonical(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function decodeV2Canonical(bytes: Buffer): unknown {
  if (bytes.length > MAX_JOURNAL_BYTES) throw new NativeStoreTransactionError('Transaction v2 journal exceeds its read limit', 'LIMIT');
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new NativeStoreTransactionError('Transaction v2 journal is not valid UTF-8', 'CORRUPT'); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new NativeStoreTransactionError('Transaction v2 journal JSON is invalid', 'CORRUPT'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || JSON.stringify(parsed) !== raw) {
    throw new NativeStoreTransactionError('Transaction v2 journal is not canonical JSON', 'CORRUPT');
  }
  return parsed;
}

export class NativeStoreTransactionError extends Error {
  readonly code: 'CORRUPT' | 'LIMIT' | 'UNCERTAIN' | 'LOCKED' | 'CONFLICT';

  constructor(message: string, code: NativeStoreTransactionError['code'], options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeStoreTransactionError';
    this.code = code;
  }
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertComponent(name: string): void {
  if (typeof name !== 'string' || name.length < 1 || name.length > 180 ||
      name === '.' || name === '..' || /[\/\\:\u0000-\u001f\u007f]/.test(name) ||
      !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new NativeStoreTransactionError('Transaction file name is not a safe single component', 'CORRUPT');
  }
}

function readBounded(directory: NativeReceiptDirectoryCapability, name: string, maxBytes: number): Buffer | null {
  let file: NativeReceiptFileCapability;
  try {
    file = directory.openRead(name);
  } catch (error) {
    if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    directory.assertEntryIdentity(name, file);
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maxBytes) {
      const chunk = file.read(Math.min(1024 * 1024, maxBytes + 1 - total));
      if (chunk.length === 0) break;
      total += chunk.length;
      if (total > maxBytes) throw new NativeStoreTransactionError('Transaction artifact exceeds its read limit', 'LIMIT');
      chunks.push(chunk);
    }
    file.assertUnchanged();
    directory.assertEntryIdentity(name, file);
    return Buffer.concat(chunks, total);
  } finally {
    file.close();
  }
}

function writeStage(directory: NativeReceiptDirectoryCapability, name: string, bytes: Buffer): void {
  const file = directory.createExclusive(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) {
        throw new Error('Transaction stage write returned an invalid byte count');
      }
      offset += written;
    }
    file.sync();
  } finally {
    file.close();
  }
}

function validateJournal(value: unknown): TransactionJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeStoreTransactionError('Store transaction journal is not an object', 'CORRUPT');
  }
  const item = value as Partial<TransactionJournal>;
  if (item.format_version !== FORMAT_VERSION ||
      typeof item.transaction_id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.transaction_id) ||
      typeof item.created_at !== 'string' || !Number.isFinite(Date.parse(item.created_at)) ||
      !Array.isArray(item.entries) || item.entries.length < 1 || item.entries.length > 8) {
    throw new NativeStoreTransactionError('Store transaction journal header is invalid', 'CORRUPT');
  }
  const { journal_sha256, ...journalBody } = item;
  if (typeof journal_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(journal_sha256) ||
      sha256(Buffer.from(JSON.stringify(journalBody), 'utf8')) !== journal_sha256) {
    throw new NativeStoreTransactionError('Store transaction journal digest is invalid', 'CORRUPT');
  }
  const names = new Set<string>();
  const stageNames = new Set<string>();
  for (const entry of item.entries) {
    if (!entry || typeof entry !== 'object') {
      throw new NativeStoreTransactionError('Store transaction journal entry is invalid', 'CORRUPT');
    }
    assertComponent(entry.name);
    assertComponent(entry.stage_name);
    if (entry.name === JOURNAL_NAME || entry.stage_name === JOURNAL_NAME ||
        entry.name === JOURNAL_V2_NAME || entry.stage_name === JOURNAL_V2_NAME ||
        entry.name.startsWith('.re-store-stage-') ||
        entry.name.startsWith(V2_STAGE_PREFIX) || entry.name.startsWith(V2_TOMBSTONE_PREFIX) ||
        entry.name.startsWith(V2_RECEIPT_PREFIX) || entry.stage_name.startsWith(V2_STAGE_PREFIX) ||
        entry.name === entry.stage_name ||
        names.has(entry.name) || stageNames.has(entry.stage_name) || names.has(entry.stage_name) ||
        !/^\.re-store-stage-[a-f0-9-]{36}-[0-8]$/.test(entry.stage_name) ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
        !Number.isSafeInteger(entry.byte_length) || entry.byte_length < 0 || entry.byte_length > MAX_FILE_BYTES) {
      throw new NativeStoreTransactionError('Store transaction journal entry fields are invalid', 'CORRUPT');
    }
    names.add(entry.name);
    stageNames.add(entry.stage_name);
  }
  return item as TransactionJournal;
}

/**
 * Crash-recoverable roll-forward coordinator for the primary store and its
 * .last-good shadow. Durable intent is published before any destination changes.
 * Staged bytes remain available until each destination has been atomically
 * replaced; recovery verifies the destination digest or republishes its stage.
 * Uncertain/corrupt artifacts are never deleted or silently overwritten.
 */
export class NativeStoreTransactionCoordinator {
  private lockHeld = false;

  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly onPhase?: (phase: NativeStoreTransactionPhase, index?: number) => void,
    /** Shared store-root directory used as the global-first fence for non-primary persistence domains. */
    private readonly globalWriterDirectory?: NativeReceiptDirectoryCapability,
  ) {}

  /** True only while this coordinator deliberately retains its native lock after an uncertain durable outcome. */
  hasRetainedLock(): boolean { return this.lockHeld; }

  private sharedFenceDirectory(): NativeReceiptDirectoryCapability {
    return this.globalWriterDirectory ?? this.directory;
  }

  private poisonSharedWriterFence(): void {
    getSharedWriterFenceState(this.sharedFenceDirectory()).poisoned = true;
  }

  private withGlobalWriterFence<T>(run: () => T): T {
    const fence = this.sharedFenceDirectory();
    const state = getSharedWriterFenceState(fence);
    if (state.poisoned) throw new NativeStoreTransactionError('Shared writer fence is poisoned pending fresh-process recovery', 'LOCKED');
    if (state.readDepth > 0) throw new NativeStoreTransactionError('A writer cannot enter a consistent-read snapshot', 'LOCKED');
    // The primary store coordinator locks this same directory in acquire().
    // Its native transaction lock is therefore already the global fence.
    if (fence === this.directory) {
      if (state.depth > 0) throw new NativeStoreTransactionError('Primary writer cannot re-enter an owned shared fence', 'LOCKED');
      return run();
    }
    if (state.depth > 0) {
      state.depth += 1;
      try { return run(); } finally { state.depth -= 1; }
    }
    fence.assertPrivate();
    lockExclusiveWithRetry(fence);
    try {
      fence.assertLocked();
      state.depth = 1;
      return run();
    } catch (error) {
      if (this.lockHeld) state.poisoned = true;
      throw error;
    } finally {
      state.depth = 0;
      if (!state.poisoned) {
        releaseSharedWriterFence(fence, state);
      }
    }
  }

  /**
   * Hold the global store-root writer fence while performing descriptor-relative
   * mutations that cannot be expressed as a single local coordinator commit.
   *
   * The callback must call markUncertain() if a mutation may have begun but its
   * durable outcome cannot be proved. That permanently poisons this in-process
   * fence and deliberately retains the native lock until capability close or
   * process exit, so only fresh-process recovery can resume writers.
   *
   * Nested shared scopes and secondary-domain coordinator commits are
   * re-entrant. A primary coordinator commit cannot be nested while its own
   * directory is serving as the global fence; perform those primary commits
   * outside this callback. Read snapshots may nest; writers may not enter from
   * a read snapshot.
   */
  runWithSharedWriterScope<T>(write: (scope: { markUncertain(): void }) => T): T {
    const fence = this.sharedFenceDirectory();
    const state = getSharedWriterFenceState(fence);
    if (state.poisoned) {
      throw new NativeStoreTransactionError('Shared writer fence is poisoned pending fresh-process recovery', 'LOCKED');
    }
    if (state.readDepth > 0) {
      throw new NativeStoreTransactionError('A writer cannot enter a consistent-read snapshot', 'LOCKED');
    }

    let uncertain = false;
    const scope = Object.freeze({
      markUncertain: () => { uncertain = true; },
    });

    if (state.depth > 0) {
      state.depth += 1;
      try {
        const result = write(scope);
        if (uncertain || state.poisoned) {
          state.poisoned = true;
          throw new NativeStoreTransactionError(
            'Shared writer scope outcome is uncertain; the global fence is retained for fresh-process recovery',
            'UNCERTAIN',
          );
        }
        return result;
      } catch (error) {
        if (uncertain) state.poisoned = true;
        throw error;
      } finally {
        state.depth -= 1;
      }
    }

    fence.assertPrivate();
    lockExclusiveWithRetry(fence);
    try {
      fence.assertLocked();
      state.depth = 1;
      const result = write(scope);
      if (uncertain || state.poisoned) {
        state.poisoned = true;
        throw new NativeStoreTransactionError(
          'Shared writer scope outcome is uncertain; the global fence is retained for fresh-process recovery',
          'UNCERTAIN',
        );
      }
      return result;
    } catch (error) {
      if (uncertain) state.poisoned = true;
      throw error;
    } finally {
      state.depth = 0;
      if (!state.poisoned) {
        releaseSharedWriterFence(fence, state);
      }
    }
  }

  /** Hold the shared store-root fence across a complete cross-domain read snapshot. */
  runWithConsistentReadSnapshot<T>(read: () => T): T {
    const fence = this.sharedFenceDirectory();
    const state = getSharedWriterFenceState(fence);
    if (state.poisoned) throw new NativeStoreTransactionError('Shared writer fence is poisoned pending fresh-process recovery', 'LOCKED');
    if (state.depth > 0) {
      state.depth += 1;
      state.readDepth += 1;
      try { return read(); }
      finally { state.readDepth -= 1; state.depth -= 1; }
    }
    fence.assertPrivate();
    lockExclusiveWithRetry(fence);
    try {
      fence.assertLocked();
      state.depth = 1;
      state.readDepth = 1;
      return read();
    } finally {
      state.readDepth = 0;
      state.depth = 0;
      if (!state.poisoned) {
        releaseSharedWriterFence(fence, state);
      }
    }
  }

  recover(): void {
    this.withGlobalWriterFence(() => this.recoverUnderLocalLock());
  }

  private recoverUnderLocalLock(): void {
    this.acquire();
    try {
      this.recoverLocked();
      this.release();
    } catch (error) {
      // Keep the directory-inode lock held on uncertain recovery. Closing the
      // owning capability during failed startup releases it; the journal and
      // all staged evidence remain available to the next startup.
      if (this.lockHeld) this.poisonSharedWriterFence();
      throw error;
    }
  }

  commit(entries: NativeStoreTransactionEntry[], preconditions: NativeStoreTransactionPrecondition[] = []): string {
    return this.withGlobalWriterFence(() => this.commitUnderLocalLock(entries, preconditions));
  }

  private commitUnderLocalLock(entries: NativeStoreTransactionEntry[], preconditions: NativeStoreTransactionPrecondition[] = []): string {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8) {
      throw new NativeStoreTransactionError('Store transaction entry count is invalid', 'LIMIT');
    }
    if (!Array.isArray(preconditions) || preconditions.length > 16) {
      throw new NativeStoreTransactionError('Store transaction precondition count is invalid', 'LIMIT');
    }
    const preconditionNames = new Set<string>();
    for (const precondition of preconditions) {
      assertComponent(precondition.name);
      if (precondition.name === JOURNAL_NAME || precondition.name === JOURNAL_V2_NAME ||
          precondition.name.startsWith('.re-store-stage-') || precondition.name.startsWith(V2_STAGE_PREFIX) ||
          precondition.name.startsWith(V2_TOMBSTONE_PREFIX) || precondition.name.startsWith(V2_RECEIPT_PREFIX) ||
          preconditionNames.has(precondition.name) ||
          (precondition.expectedSha256 !== null &&
            (typeof precondition.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(precondition.expectedSha256)))) {
        throw new NativeStoreTransactionError('Store transaction precondition is invalid', 'LIMIT');
      }
      preconditionNames.add(precondition.name);
    }
    const names = new Set<string>();
    for (const entry of entries) {
      assertComponent(entry.name);
      if (entry.name === JOURNAL_NAME || entry.name === JOURNAL_V2_NAME ||
          entry.name.startsWith('.re-store-stage-') || entry.name.startsWith(V2_STAGE_PREFIX) ||
          entry.name.startsWith(V2_TOMBSTONE_PREFIX) || entry.name.startsWith(V2_RECEIPT_PREFIX) ||
          names.has(entry.name) || !Buffer.isBuffer(entry.bytes) || entry.bytes.length > MAX_FILE_BYTES ||
          (entry.expectedCurrentSha256 !== undefined && entry.expectedCurrentSha256 !== null &&
            (typeof entry.expectedCurrentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.expectedCurrentSha256)))) {
        throw new NativeStoreTransactionError('Store transaction entry is invalid', 'LIMIT');
      }
      names.add(entry.name);
    }

    this.acquire();
    let intentDurable = false;
    try {
      this.recoverLocked();
      // Assertion-only preconditions are rechecked under the same directory-inode
      // flock as publication. This serializes key revocation/rotation against effects.
      for (const precondition of preconditions) {
        const current = readBounded(this.directory, precondition.name, MAX_FILE_BYTES);
        if (precondition.expectedSha256 === null ? current !== null :
            !current || sha256(current) !== precondition.expectedSha256) {
          throw new NativeStoreTransactionError(`Transaction assertion precondition failed: ${precondition.name}`, 'CONFLICT');
        }
      }
      // Compare-and-swap preconditions are checked while the same directory
      // flock that protects journal publication is held. An already-published
      // exact desired generation is accepted as an idempotent retry.
      for (const entry of entries) {
        if (entry.expectedCurrentSha256 === undefined) continue;
        const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
        const desiredMatches = current !== null &&
          current.length === entry.bytes.length && sha256(current) === sha256(entry.bytes);
        if (desiredMatches) continue;
        if (entry.expectedCurrentSha256 === null) {
          if (current !== null) {
            throw new NativeStoreTransactionError(`Transaction precondition failed: ${entry.name} must be absent`, 'CONFLICT');
          }
        } else if (!current || sha256(current) !== entry.expectedCurrentSha256) {
          throw new NativeStoreTransactionError(`Transaction precondition failed: ${entry.name} no longer matches the expected generation`, 'CONFLICT');
        }
      }
      const transactionId = crypto.randomUUID();
      // Do not create staged artifacts for destinations that already contain
      // the exact requested generation. This keeps idempotent/no-op commits
      // from accumulating unreferenced stage files.
      const pendingEntries = entries.filter((entry) => {
        const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
        return !current || current.length !== entry.bytes.length || sha256(current) !== sha256(entry.bytes);
      });
      if (pendingEntries.length === 0) {
        this.release();
        return transactionId;
      }
      const journalEntries: JournalEntry[] = pendingEntries.map((entry, index) => ({
        name: entry.name,
        stage_name: `.re-store-stage-${transactionId}-${index}`,
        sha256: sha256(entry.bytes),
        byte_length: entry.bytes.length,
      }));

      for (let index = 0; index < pendingEntries.length; index += 1) {
        writeStage(this.directory, journalEntries[index].stage_name, pendingEntries[index].bytes);
      }

      const journalBody = {
        format_version: FORMAT_VERSION,
        transaction_id: transactionId,
        created_at: new Date().toISOString(),
        entries: journalEntries,
      };
      const journal: TransactionJournal = {
        ...journalBody,
        journal_sha256: sha256(Buffer.from(JSON.stringify(journalBody), 'utf8')),
      };
      const journalBytes = Buffer.from(JSON.stringify(journal), 'utf8');
      if (journalBytes.length > MAX_JOURNAL_BYTES) {
        throw new NativeStoreTransactionError('Store transaction journal exceeds its size limit', 'LIMIT');
      }
      const journalStage = `.re-store-stage-${transactionId}-${pendingEntries.length}`;
      writeStage(this.directory, journalStage, journalBytes);
      this.publishStage(journalStage, JOURNAL_NAME, false);
      // Publication makes the intent visible. From this point onward, even a
      // failed directory fsync is an uncertain outcome: retain the lock and
      // let fresh-process recovery decide whether the journal survived.
      intentDurable = true;
      this.directory.sync();
      this.onPhase?.('after_intent_durable');

      for (let index = 0; index < journalEntries.length; index += 1) {
        this.publishEntryIfNeeded(journalEntries[index]);
        this.onPhase?.('after_target_published', index);
      }
      this.directory.sync();
      this.onPhase?.('after_targets_synced');
      this.verifyTargets(journalEntries);
      this.removeJournal(JOURNAL_NAME);
      // A process can die after unlink but before the directory fsync. Keep this
      // boundary explicit so fresh-process tests cover the ambiguous durability window.
      this.onPhase?.('after_journal_unlinked_before_sync');
      this.directory.sync();
      this.onPhase?.('after_journal_removed');
      this.release();
      return transactionId;
    } catch (error) {
      if (!intentDurable && this.lockHeld) {
        try { this.release(); } catch { /* preserve original pre-intent failure */ }
      }
      // Once intent publication begins, keep the lock as a recovery fence.
      // A process restart releases the kernel lock and replays the durable journal.
      if (this.lockHeld) this.poisonSharedWriterFence();
      throw error;
    }
  }

  commitWithRemovals(
    entries: NativeStoreTransactionEntry[],
    removals: NativeStoreTransactionRemoval[],
  ): string {
    return this.withGlobalWriterFence(() => this.commitWithRemovalsUnderLocalLock(entries, removals));
  }

  private commitWithRemovalsUnderLocalLock(
    entries: NativeStoreTransactionEntry[],
    removals: NativeStoreTransactionRemoval[],
  ): string {
    if (!Array.isArray(entries) || !Array.isArray(removals) ||
        entries.length + removals.length < 1 || entries.length + removals.length > 8) {
      throw new NativeStoreTransactionError('Store transaction v2 operation count is invalid', 'LIMIT');
    }
    const names = new Set<string>();
    for (const entry of entries) {
      assertComponent(entry.name);
      if (entry.name === JOURNAL_NAME || entry.name === JOURNAL_V2_NAME ||
          entry.name.startsWith('.re-store-stage-') || entry.name.startsWith(V2_STAGE_PREFIX) ||
          entry.name.startsWith(V2_TOMBSTONE_PREFIX) || entry.name.startsWith(V2_RECEIPT_PREFIX) ||
          names.has(entry.name) || !Buffer.isBuffer(entry.bytes) || entry.bytes.length > MAX_FILE_BYTES ||
          (entry.expectedCurrentSha256 !== undefined && entry.expectedCurrentSha256 !== null &&
            !/^[a-f0-9]{64}$/.test(entry.expectedCurrentSha256))) {
        throw new NativeStoreTransactionError('Store transaction v2 publish entry is invalid', 'LIMIT');
      }
      names.add(entry.name);
    }
    for (const removal of removals) {
      assertComponent(removal.name);
      if (!removal || typeof removal !== 'object' || names.has(removal.name) ||
          removal.expected?.name !== removal.name ||
          removal.name === JOURNAL_NAME || removal.name === JOURNAL_V2_NAME ||
          removal.name.startsWith('.re-store-stage-') || removal.name.startsWith(V2_STAGE_PREFIX) ||
          removal.name.startsWith(V2_TOMBSTONE_PREFIX) || removal.name.startsWith(V2_RECEIPT_PREFIX) ||
          (removal.expected.type !== 'file' && removal.expected.type !== 'directory')) {
        throw new NativeStoreTransactionError('Store transaction v2 removal entry is invalid', 'LIMIT');
      }
      exactIdentity(removal.expected);
      names.add(removal.name);
    }

    this.acquire();
    let intentDurable = false;
    try {
      this.recoverLocked();
      for (const entry of entries) {
        if (entry.expectedCurrentSha256 === undefined) continue;
        const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
        const desiredMatches = current !== null &&
          current.length === entry.bytes.length && sha256(current) === sha256(entry.bytes);
        if (desiredMatches) continue;
        if (entry.expectedCurrentSha256 === null) {
          if (current !== null) throw new NativeStoreTransactionError(`Transaction precondition failed: ${entry.name} must be absent`, 'CONFLICT');
        } else if (!current || sha256(current) !== entry.expectedCurrentSha256) {
          throw new NativeStoreTransactionError(`Transaction precondition failed: ${entry.name} no longer matches the expected generation`, 'CONFLICT');
        }
      }
      for (const removal of removals) {
        const current = this.findEntry(removal.name);
        if (!current) throw new NativeStoreTransactionError(`Transaction removal target ${removal.name} is absent`, 'CONFLICT');
        assertV2Identity(current, exactIdentity(removal.expected), false);
      }

      const pendingEntries = entries.filter(entry => {
        const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
        return !current || current.length !== entry.bytes.length || sha256(current) !== sha256(entry.bytes);
      });
      if (pendingEntries.length === 0 && removals.length === 0) {
        const noOpId = crypto.randomUUID();
        this.release();
        return noOpId;
      }

      const transactionId = crypto.randomUUID();
      const operations: V2Operation[] = [];
      for (const entry of pendingEntries) {
        const stageName = `${V2_STAGE_PREFIX}${transactionId}-${operations.length}`;
        operations.push({ kind: 'publish', name: entry.name, stage_name: stageName, sha256: sha256(entry.bytes), byte_length: entry.bytes.length });
        writeStage(this.directory, stageName, entry.bytes);
      }
      for (const removal of removals) {
        const index = operations.length;
        operations.push({
          kind: 'remove',
          name: removal.name,
          tombstone_name: `${V2_TOMBSTONE_PREFIX}${transactionId}-${index}`,
          receipt_name: `${V2_RECEIPT_PREFIX}${transactionId}-${index}`,
          expected: exactIdentity(removal.expected),
        });
      }
      const journalBody: V2JournalBody = {
        format_version: 2,
        transaction_id: transactionId,
        created_at: new Date().toISOString(),
        operations,
      };
      const journal: V2Journal = { ...journalBody, journal_sha256: sha256(encodeV2Canonical(journalBody)) };
      const journalBytes = encodeV2Canonical(journal);
      if (journalBytes.length > MAX_JOURNAL_BYTES) {
        throw new NativeStoreTransactionError('Store transaction v2 journal exceeds its size limit', 'LIMIT');
      }
      const journalStage = `${V2_STAGE_PREFIX}${transactionId}-journal`;
      writeStage(this.directory, journalStage, journalBytes);
      this.publishStage(journalStage, JOURNAL_V2_NAME, true);
      intentDurable = true;
      this.directory.sync();
      this.onPhase?.('after_intent_durable');

      for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index];
        if (operation.kind === 'publish') {
          this.publishV2EntryIfNeeded(operation);
          this.onPhase?.('after_target_published', index);
        } else {
          this.applyV2Removal(journal, operation, index);
        }
      }
      this.directory.sync();
      this.verifyV2Operations(journal);
      this.removeJournal(JOURNAL_V2_NAME);
      this.onPhase?.('after_journal_unlinked_before_sync');
      this.directory.sync();
      this.onPhase?.('after_journal_removed');
      this.release();
      return transactionId;
    } catch (error) {
      if (!intentDurable && this.lockHeld) {
        try { this.release(); } catch { /* preserve original pre-intent failure */ }
      }
      if (this.lockHeld) this.poisonSharedWriterFence();
      throw error;
    }
  }

  private acquire(): void {
    if (this.lockHeld) throw new NativeStoreTransactionError('Store transaction lock is already held by this coordinator', 'LOCKED');
    this.directory.assertPrivate();
    lockExclusiveWithRetry(this.directory);
    this.lockHeld = true;
    this.directory.assertLocked();
  }

  private release(): void {
    if (!this.lockHeld) return;
    this.directory.assertLocked();
    this.directory.unlock();
    this.lockHeld = false;
  }

  private publishStage(stageName: string, destinationName: string, noReplace: boolean): void {
    let staged: NativeReceiptFileCapability | null = null;
    try {
      staged = this.directory.openRead(stageName);
      this.directory.assertEntryIdentity(stageName, staged);
      this.directory.publishFileBetween(stageName, staged, this.directory, destinationName, noReplace);
    } finally {
      if (staged) staged.close();
    }
  }

  private publishEntryIfNeeded(entry: JournalEntry): void {
    const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
    if (current && current.length === entry.byte_length && sha256(current) === entry.sha256) return;

    const staged = readBounded(this.directory, entry.stage_name, MAX_FILE_BYTES);
    if (!staged || staged.length !== entry.byte_length || sha256(staged) !== entry.sha256) {
      throw new NativeStoreTransactionError(
        `Transaction ${entry.name} is uncertain: neither the destination nor its staged bytes match the durable intent`,
        'UNCERTAIN',
      );
    }
    this.publishStage(entry.stage_name, entry.name, false);
    this.directory.sync();
  }

  private verifyTargets(entries: JournalEntry[]): void {
    for (const entry of entries) {
      const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
      if (!current || current.length !== entry.byte_length || sha256(current) !== entry.sha256) {
        throw new NativeStoreTransactionError(
          `Transaction destination ${entry.name} failed post-publication digest verification`,
          'UNCERTAIN',
        );
      }
    }
  }

  private recoverLocked(): void {
    const raw = readBounded(this.directory, JOURNAL_NAME, MAX_JOURNAL_BYTES);
    if (raw) {
      let parsed: unknown;
      try { parsed = JSON.parse(raw.toString('utf8')); }
      catch { throw new NativeStoreTransactionError('Store transaction journal JSON is corrupt; evidence was preserved', 'CORRUPT'); }
      const journal = validateJournal(parsed);
      for (const entry of journal.entries) this.publishEntryIfNeeded(entry);
      this.directory.sync();
      this.verifyTargets(journal.entries);
      this.removeJournal(JOURNAL_NAME);
      this.onPhase?.('after_journal_unlinked_before_sync');
      this.directory.sync();
    }
    this.recoverV2Locked();
  }

  private recoverV2Locked(): void {
    const raw = readBounded(this.directory, JOURNAL_V2_NAME, MAX_JOURNAL_BYTES);
    if (!raw) return;
    const journal = validateV2Journal(decodeV2Canonical(raw));
    for (let index = 0; index < journal.operations.length; index += 1) {
      const operation = journal.operations[index];
      if (operation.kind === 'publish') this.publishV2EntryIfNeeded(operation);
      else this.applyV2Removal(journal, operation, index);
    }
    this.directory.sync();
    this.verifyV2Operations(journal);
    this.removeJournal(JOURNAL_V2_NAME);
    this.directory.sync();
  }

  private publishV2EntryIfNeeded(entry: Extract<V2Operation, { kind: 'publish' }>): void {
    const current = readBounded(this.directory, entry.name, MAX_FILE_BYTES);
    if (current && current.length === entry.byte_length && sha256(current) === entry.sha256) return;
    const staged = readBounded(this.directory, entry.stage_name, MAX_FILE_BYTES);
    if (!staged || staged.length !== entry.byte_length || sha256(staged) !== entry.sha256) {
      throw new NativeStoreTransactionError(`Transaction v2 publish ${entry.name} is uncertain: target and stage do not match`, 'UNCERTAIN');
    }
    this.publishStage(entry.stage_name, entry.name, false);
    this.directory.sync();
  }

  private applyV2Removal(journal: V2Journal, operation: Extract<V2Operation, { kind: 'remove' }>, index: number): void {
    const expectedDigest = sha256(encodeV2Canonical(operation.expected));
    const existingReceipt = readBounded(this.directory, operation.receipt_name, MAX_JOURNAL_BYTES);
    if (existingReceipt) {
      this.validateV2RemovalReceipt(existingReceipt, journal, operation, index, expectedDigest);
      if (this.findEntry(operation.name) || this.findEntry(operation.tombstone_name)) {
        throw new NativeStoreTransactionError('Removal receipt exists while its bound target or tombstone remains', 'UNCERTAIN');
      }
      return;
    }
    const receiptStage = `${V2_STAGE_PREFIX}${journal.transaction_id}-receipt-${index}`;
    const stagedReceipt = readBounded(this.directory, receiptStage, MAX_JOURNAL_BYTES);
    if (stagedReceipt) {
      this.validateV2RemovalReceipt(stagedReceipt, journal, operation, index, expectedDigest);
      if (this.findEntry(operation.name) || this.findEntry(operation.tombstone_name)) {
        throw new NativeStoreTransactionError('Staged removal receipt exists while its target or tombstone remains', 'UNCERTAIN');
      }
      this.publishStage(receiptStage, operation.receipt_name, true);
      this.directory.sync();
      return;
    }

    let tombstone = this.findEntry(operation.tombstone_name);
    if (tombstone && this.findEntry(operation.name)) {
      throw new NativeStoreTransactionError('Original target name reappeared while its tombstone exists', 'UNCERTAIN');
    }
    if (!tombstone) {
      const original = this.findEntry(operation.name);
      if (!original) throw new NativeStoreTransactionError('Removal target and tombstone are both absent without a durable receipt', 'UNCERTAIN');
      assertV2Identity(original, operation.expected, false);
      if (operation.expected.type === 'file') {
        const pinned = this.directory.openRead(operation.name);
        try {
          this.directory.assertEntryIdentity(operation.name, pinned);
          pinned.assertIdentity(original);
          const moved = this.directory.movePinnedToTombstone(operation.name, operation.tombstone_name, pinned);
          if (moved !== 'moved') throw new NativeStoreTransactionError(`Pinned file move did not complete: ${moved}`, 'UNCERTAIN');
        } finally { pinned.close(); }
      } else {
        const pinned = this.directory.openChild(operation.name);
        try {
          this.directory.assertChildIdentity(operation.name, pinned);
          pinned.assertIdentity(original);
          const moved = this.directory.moveDirectoryToTombstone(operation.name, operation.tombstone_name, pinned);
          if (moved !== 'moved') throw new NativeStoreTransactionError(`Pinned directory move did not complete: ${moved}`, 'UNCERTAIN');
        } finally { pinned.close(); }
      }
      this.onPhase?.('after_remove_tombstone_moved', index);
      tombstone = this.findEntry(operation.tombstone_name);
      if (!tombstone) throw new NativeStoreTransactionError('Moved tombstone is not visible after native rename', 'UNCERTAIN');
    }
    assertV2Identity(tombstone, operation.expected, true);
    if (operation.expected.type === 'file') {
      const pinned = this.directory.openRead(operation.tombstone_name);
      try {
        this.directory.assertEntryIdentity(operation.tombstone_name, pinned);
        const outcome = this.directory.unlinkPinnedTombstone(operation.tombstone_name, pinned);
        if (outcome !== 'removed') throw new NativeStoreTransactionError(`Pinned file tombstone removal did not complete: ${outcome}`, 'UNCERTAIN');
      } finally { pinned.close(); }
    } else {
      const pinned = this.directory.openChild(operation.tombstone_name);
      try {
        this.directory.assertChildIdentity(operation.tombstone_name, pinned);
        const outcome = this.directory.rmdirPinnedTombstone(operation.tombstone_name, pinned);
        if (outcome !== 'removed') throw new NativeStoreTransactionError(`Pinned directory tombstone removal did not complete: ${outcome}; non-empty directories are preserved`, 'UNCERTAIN');
      } finally { pinned.close(); }
    }
    this.onPhase?.('after_remove_tombstone_unlinked', index);
    this.directory.sync();
    if (this.findEntry(operation.name)) {
      throw new NativeStoreTransactionError('Original target name reappeared before the removal receipt was published', 'UNCERTAIN');
    }
    const receiptBody = {
      format_version: 2,
      transaction_id: journal.transaction_id,
      operation_index: index,
      name: operation.name,
      expected_identity_sha256: expectedDigest,
      outcome: 'removed',
    };
    const receipt = { ...receiptBody, receipt_sha256: sha256(encodeV2Canonical(receiptBody)) };
    writeStage(this.directory, receiptStage, encodeV2Canonical(receipt));
    this.onPhase?.('after_remove_receipt_staged', index);
    this.publishStage(receiptStage, operation.receipt_name, true);
    this.directory.sync();
  }

  private validateV2RemovalReceipt(
    bytes: Buffer,
    journal: V2Journal,
    operation: Extract<V2Operation, { kind: 'remove' }>,
    index: number,
    expectedDigest: string,
  ): void {
    const parsed = decodeV2Canonical(bytes) as Record<string, unknown>;
    const { receipt_sha256, ...body } = parsed;
    if (typeof receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt_sha256) ||
        sha256(encodeV2Canonical(body)) !== receipt_sha256 ||
        body.format_version !== 2 || body.transaction_id !== journal.transaction_id ||
        body.operation_index !== index || body.name !== operation.name ||
        body.expected_identity_sha256 !== expectedDigest || body.outcome !== 'removed') {
      throw new NativeStoreTransactionError('Removal receipt does not bind the transaction operation', 'CORRUPT');
    }
  }

  private verifyV2Operations(journal: V2Journal): void {
    for (let index = 0; index < journal.operations.length; index += 1) {
      const operation = journal.operations[index];
      if (operation.kind === 'publish') {
        const current = readBounded(this.directory, operation.name, MAX_FILE_BYTES);
        if (!current || current.length !== operation.byte_length || sha256(current) !== operation.sha256) {
          throw new NativeStoreTransactionError(`Transaction v2 target ${operation.name} failed digest verification`, 'UNCERTAIN');
        }
      } else {
        const receipt = readBounded(this.directory, operation.receipt_name, MAX_JOURNAL_BYTES);
        if (!receipt) throw new NativeStoreTransactionError('Transaction v2 removal receipt is missing', 'UNCERTAIN');
        this.validateV2RemovalReceipt(receipt, journal, operation, index, sha256(encodeV2Canonical(operation.expected)));
        if (this.findEntry(operation.name) || this.findEntry(operation.tombstone_name)) {
          throw new NativeStoreTransactionError('Transaction v2 removal target reappeared before journal completion', 'UNCERTAIN');
        }
      }
    }
  }

  private findEntry(name: string): NativeReceiptEntryMetadata | null {
    return this.directory.listEntries().find(entry => entry.name === name) ?? null;
  }

  private removeJournal(name: string): void {
    const pinned = this.directory.openRead(name);
    try {
      this.directory.assertEntryIdentity(name, pinned);
      const outcome = this.directory.unlinkPinned(name, pinned);
      if (outcome !== 'removed') throw new NativeStoreTransactionError(`Transaction journal removal did not complete: ${outcome}`, 'UNCERTAIN');
    } finally { pinned.close(); }
  }
}
