import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './receiptArchive/nativeCapability.ts';

const JOURNAL_NAME = 're-store-transaction.json';
const JOURNAL_V2_NAME = 're-store-transaction-v2.json';
const V2_STAGE_PREFIX = '.re-store-v2-stage-';
const V2_TOMBSTONE_PREFIX = '.re-store-v2-tombstone-';
const V2_RECEIPT_PREFIX = '.re-store-v2-receipt-';
const FORMAT_VERSION = 1;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 64 * 1024;

export type NativeStoreTransactionPhase =
  | 'after_intent_durable'
  | 'after_target_published'
  | 'after_targets_synced'
  | 'after_journal_removed'
  | 'after_journal_unlinked_before_sync'
  | 'after_remove_tombstone_moved'
  | 'after_remove_tombstone_unlinked';

export interface NativeStoreTransactionEntry {
  name: string;
  bytes: Buffer;
  /** Optional compare-and-swap guard. null means the target must be absent. */
  expectedCurrentSha256?: string | null;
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
  for (const operation of item.operations) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      throw new NativeStoreTransactionError('Transaction operation is invalid', 'CORRUPT');
    }
    assertComponent(operation.name);
    if (names.has(operation.name) || operation.name === JOURNAL_NAME || operation.name === JOURNAL_V2_NAME) {
      throw new NativeStoreTransactionError('Transaction target names are duplicated or reserved', 'CORRUPT');
    }
    names.add(operation.name);
    if (operation.kind === 'publish') {
      assertComponent(operation.stage_name);
      if (!operation.stage_name.startsWith(V2_STAGE_PREFIX) ||
          typeof operation.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(operation.sha256) ||
          !Number.isSafeInteger(operation.byte_length) || operation.byte_length < 0 ||
          operation.byte_length > MAX_FILE_BYTES || artifacts.has(operation.stage_name)) {
        throw new NativeStoreTransactionError('Transaction publish operation is malformed', 'CORRUPT');
      }
      artifacts.add(operation.stage_name);
    } else if (operation.kind === 'remove') {
      assertComponent(operation.tombstone_name);
      assertComponent(operation.receipt_name);
      if (!operation.tombstone_name.startsWith(V2_TOMBSTONE_PREFIX) ||
          !operation.receipt_name.startsWith(V2_RECEIPT_PREFIX) ||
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
        entry.name.startsWith('.re-store-stage-') || entry.name === entry.stage_name ||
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
  ) {}

  recover(): void {
    this.acquire();
    try {
      this.recoverLocked();
      this.release();
    } catch (error) {
      // Keep the directory-inode lock held on uncertain recovery. Closing the
      // owning capability during failed startup releases it; the journal and
      // all staged evidence remain available to the next startup.
      throw error;
    }
  }

  commit(entries: NativeStoreTransactionEntry[]): string {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8) {
      throw new NativeStoreTransactionError('Store transaction entry count is invalid', 'LIMIT');
    }
    const names = new Set<string>();
    for (const entry of entries) {
      assertComponent(entry.name);
      if (entry.name === JOURNAL_NAME || entry.name.startsWith('.re-store-stage-') ||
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
      this.directory.unlink(JOURNAL_NAME);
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
      throw error;
    }
  }

  private acquire(): void {
    if (this.lockHeld) throw new NativeStoreTransactionError('Store transaction lock is already held by this coordinator', 'LOCKED');
    this.directory.lockExclusive();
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
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new NativeStoreTransactionError('Store transaction journal JSON is corrupt; evidence was preserved', 'CORRUPT');
    }
    const journal = validateJournal(parsed);
    for (const entry of journal.entries) this.publishEntryIfNeeded(entry);
    this.directory.sync();
    this.verifyTargets(journal.entries);
    this.directory.unlink(JOURNAL_NAME);
    // Recovery has the same unlink/fsync crash window as the normal commit path.
    this.onPhase?.('after_journal_unlinked_before_sync');
    this.directory.sync();
  }
}
