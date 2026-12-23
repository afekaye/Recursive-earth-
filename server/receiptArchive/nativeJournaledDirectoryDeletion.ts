import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './nativeCapability.ts';

const FORMAT_VERSION = 1;
const MAX_ARTIFACT_BYTES = 16 * 1024;
const INTENT_PREFIX = '.re-rmdir-intent-';
const RECEIPT_PREFIX = '.re-rmdir-receipt-';
const STAGE_PREFIX = '.re-rmdir-stage-';

export type NativeJournaledDirectoryDeletionPhase =
  | 'after_intent_durable'
  | 'after_directory_tombstoned'
  | 'after_directory_removed'
  | 'after_receipt_durable'
  | 'after_intent_unlinked_before_sync'
  | 'after_recovery_complete';

export class NativeJournaledDirectoryDeletionError extends Error {
  readonly code: 'CORRUPT' | 'LIMIT' | 'UNCERTAIN' | 'LOCKED';

  constructor(message: string, code: NativeJournaledDirectoryDeletionError['code'], options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeJournaledDirectoryDeletionError';
    this.code = code;
  }
}

interface DirectoryIdentity {
  identity_version: 3;
  type: 'directory';
  dev64: string;
  ino64: string;
  mode: number;
}

interface IntentBody {
  format_version: number;
  operation_id: string;
  original_name: string;
  tombstone_name: string;
  expected: DirectoryIdentity;
}

interface Intent extends IntentBody { intent_sha256: string; }
interface ReceiptBody {
  format_version: number;
  operation_id: string;
  intent_sha256: string;
  outcome: 'removed';
}
interface Receipt extends ReceiptBody { receipt_sha256: string; }

function digest(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonical(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function component(name: string): void {
  if (typeof name !== 'string' || name.length < 1 || name.length > 180 ||
      name === '.' || name === '..' || /[\\/\\\\:\\u0000-\\u001f\\u007f]/.test(name) ||
      !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new NativeJournaledDirectoryDeletionError('Directory deletion component is invalid', 'CORRUPT');
  }
}

function identityOf(entry: NativeReceiptEntryMetadata): DirectoryIdentity {
  if (entry.identityVersion !== 3 || entry.type !== 'directory' ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      entry.dev64 < 0n || entry.ino64 < 0n || !Number.isInteger(entry.mode)) {
    throw new NativeJournaledDirectoryDeletionError('Exact native directory identity v3 is required', 'CORRUPT');
  }
  return {
    identity_version: 3,
    type: 'directory',
    dev64: entry.dev64.toString(),
    ino64: entry.ino64.toString(),
    mode: entry.mode,
  };
}

function assertPinnedIdentity(actual: NativeReceiptEntryMetadata, expected: DirectoryIdentity): void {
  if (actual.identityVersion !== 3 || actual.type !== 'directory' ||
      actual.dev64 !== BigInt(expected.dev64) || actual.ino64 !== BigInt(expected.ino64) ||
      actual.mode !== expected.mode) {
    throw new NativeJournaledDirectoryDeletionError('Pinned directory identity differs from durable intent', 'UNCERTAIN');
  }
}

function readArtifact(directory: NativeReceiptDirectoryCapability, name: string): Buffer | null {
  let file: NativeReceiptFileCapability;
  try { file = directory.openRead(name); }
  catch (error) {
    if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    directory.assertEntryIdentity(name, file);
    const bytes = file.read(MAX_ARTIFACT_BYTES + 1);
    if (bytes.length > MAX_ARTIFACT_BYTES) {
      throw new NativeJournaledDirectoryDeletionError('Directory deletion artifact exceeds limit', 'LIMIT');
    }
    file.assertUnchanged();
    directory.assertEntryIdentity(name, file);
    return bytes;
  } finally { file.close(); }
}

function writeExclusive(directory: NativeReceiptDirectoryCapability, name: string, bytes: Buffer): void {
  if (bytes.length > MAX_ARTIFACT_BYTES) {
    throw new NativeJournaledDirectoryDeletionError('Directory deletion artifact exceeds limit', 'LIMIT');
  }
  const file = directory.createExclusive(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) {
        throw new NativeJournaledDirectoryDeletionError('Native artifact write returned invalid length', 'UNCERTAIN');
      }
      offset += written;
    }
    file.sync();
  } finally { file.close(); }
}

function decode(bytes: Buffer): unknown {
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new NativeJournaledDirectoryDeletionError('Directory deletion artifact is not UTF-8', 'CORRUPT'); }
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new NativeJournaledDirectoryDeletionError('Directory deletion artifact JSON is invalid', 'CORRUPT'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value) !== raw) {
    throw new NativeJournaledDirectoryDeletionError('Directory deletion artifact is not canonical JSON', 'CORRUPT');
  }
  return value;
}

function validateIdentity(value: unknown): DirectoryIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDirectoryDeletionError('Directory identity is malformed', 'CORRUPT');
  }
  const item = value as Partial<DirectoryIdentity>;
  if (item.identity_version !== 3 || item.type !== 'directory' ||
      typeof item.dev64 !== 'string' || !/^(0|[1-9][0-9]*)$/.test(item.dev64) ||
      typeof item.ino64 !== 'string' || !/^(0|[1-9][0-9]*)$/.test(item.ino64) ||
      !Number.isInteger(item.mode)) {
    throw new NativeJournaledDirectoryDeletionError('Directory identity fields are invalid', 'CORRUPT');
  }
  return item as DirectoryIdentity;
}

function validateIntent(value: unknown): Intent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDirectoryDeletionError('Directory intent is malformed', 'CORRUPT');
  }
  const item = value as Partial<Intent>;
  if (item.format_version !== FORMAT_VERSION ||
      typeof item.operation_id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.operation_id) ||
      typeof item.original_name !== 'string' || typeof item.tombstone_name !== 'string' ||
      typeof item.intent_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.intent_sha256)) {
    throw new NativeJournaledDirectoryDeletionError('Directory intent header is invalid', 'CORRUPT');
  }
  component(item.original_name);
  component(item.tombstone_name);
  if (!item.tombstone_name.startsWith('.re-tombstone-dir-') || item.original_name === item.tombstone_name) {
    throw new NativeJournaledDirectoryDeletionError('Directory tombstone binding is invalid', 'CORRUPT');
  }
  const expected = validateIdentity(item.expected);
  const { intent_sha256, ...body } = item;
  if (digest(canonical(body)) !== intent_sha256) {
    throw new NativeJournaledDirectoryDeletionError('Directory intent digest mismatch', 'CORRUPT');
  }
  return { ...(body as IntentBody), expected, intent_sha256 } as Intent;
}

function validateReceipt(value: unknown, intent: Intent): Receipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDirectoryDeletionError('Directory receipt is malformed', 'CORRUPT');
  }
  const item = value as Partial<Receipt>;
  if (item.format_version !== FORMAT_VERSION || item.operation_id !== intent.operation_id ||
      item.intent_sha256 !== intent.intent_sha256 || item.outcome !== 'removed' ||
      typeof item.receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.receipt_sha256)) {
    throw new NativeJournaledDirectoryDeletionError('Directory receipt does not bind its intent', 'CORRUPT');
  }
  const { receipt_sha256, ...body } = item;
  if (digest(canonical(body)) !== receipt_sha256) {
    throw new NativeJournaledDirectoryDeletionError('Directory receipt digest mismatch', 'CORRUPT');
  }
  return item as Receipt;
}

/**
 * Journaled, descriptor-relative deletion of empty directories.
 *
 * Non-empty directories are never recursively traversed or removed. They remain
 * at the durable tombstone name with their intent retained for explicit review.
 */
export class NativeJournaledDirectoryDeletion {
  private lockHeld = false;

  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly onPhase?: (phase: NativeJournaledDirectoryDeletionPhase, operationId: string) => void,
  ) {}

  remove(name: string): string {
    component(name);
    this.acquire();
    const operationId = crypto.randomUUID();
    const tombstoneName = `.re-tombstone-dir-${operationId}`;
    const intentName = `${INTENT_PREFIX}${operationId}.json`;
    let durable = false;
    try {
      this.recoverLocked();
      const entry = this.directory.listEntries().find(candidate => candidate.name === name);
      if (!entry) throw new NativeJournaledDirectoryDeletionError('Directory deletion target is absent', 'UNCERTAIN');
      const expected = identityOf(entry);
      const pinned = this.directory.openChild(name);
      try {
        this.directory.assertChildIdentity(name, pinned);
        pinned.assertIdentity(entry);
        const body: IntentBody = { format_version: FORMAT_VERSION, operation_id: operationId, original_name: name, tombstone_name: tombstoneName, expected };
        const intent: Intent = { ...body, intent_sha256: digest(canonical(body)) };
        writeExclusive(this.directory, `${STAGE_PREFIX}${operationId}`, canonical(intent));
        this.directory.publish(`${STAGE_PREFIX}${operationId}`, intentName, true);
        this.directory.sync();
        durable = true;
        this.onPhase?.('after_intent_durable', operationId);
        const moved = this.directory.moveDirectoryToTombstone(name, tombstoneName, pinned);
        if (moved !== 'moved') throw new NativeJournaledDirectoryDeletionError(`Pinned directory move did not complete: ${moved}`, 'UNCERTAIN');
      } finally { pinned.close(); }
      this.onPhase?.('after_directory_tombstoned', operationId);
      const intentBytes = readArtifact(this.directory, intentName);
      if (!intentBytes) throw new NativeJournaledDirectoryDeletionError('Durable directory intent disappeared', 'UNCERTAIN');
      this.finish(validateIntent(decode(intentBytes)));
      this.onPhase?.('after_directory_removed', operationId);
      const current = validateIntent(decode(intentBytes));
      this.publishReceipt(current);
      this.onPhase?.('after_receipt_durable', operationId);
      this.removeIntent(intentName);
      this.onPhase?.('after_intent_unlinked_before_sync', operationId);
      this.directory.sync();
      return operationId;
    } catch (error) {
      // A durable intent must survive errors, but the OS lock must not remain
      // held by this live object: the next recovery attempt must be able to retry.
      if (this.lockHeld) this.release();
      throw error;
    } finally {
      if (this.lockHeld) this.release();
    }
  }

  recover(): void {
    this.acquire();
    try {
      this.recoverLocked();
      this.onPhase?.('after_recovery_complete', 'recovery');
    } finally { if (this.lockHeld) this.release(); }
  }

  private acquire(): void {
    if (this.lockHeld) throw new NativeJournaledDirectoryDeletionError('Directory deletion lock is already held', 'LOCKED');
    this.directory.assertPrivate();
    this.directory.lockExclusive();
    this.lockHeld = true;
    this.directory.assertLocked();
  }

  private release(): void {
    this.directory.assertLocked();
    this.directory.unlock();
    this.lockHeld = false;
  }

  private recoverLocked(): void {
    const names = this.directory.listEntries().map(entry => entry.name)
      .filter(name => name.startsWith(INTENT_PREFIX) && name.endsWith('.json')).sort();
    for (const intentName of names) {
      const bytes = readArtifact(this.directory, intentName);
      if (!bytes) throw new NativeJournaledDirectoryDeletionError('Directory intent disappeared during recovery', 'UNCERTAIN');
      const intent = validateIntent(decode(bytes));
      if (intentName !== `${INTENT_PREFIX}${intent.operation_id}.json`) {
        throw new NativeJournaledDirectoryDeletionError('Directory intent filename mismatch', 'CORRUPT');
      }
      const receiptName = `${RECEIPT_PREFIX}${intent.operation_id}.json`;
      const receiptBytes = readArtifact(this.directory, receiptName);
      if (receiptBytes) {
        validateReceipt(decode(receiptBytes), intent);
        if (this.entryExists(intent.original_name) || this.entryExists(intent.tombstone_name)) {
          throw new NativeJournaledDirectoryDeletionError('Receipt exists while a bound directory remains', 'UNCERTAIN');
        }
        this.removeIntent(intentName);
        this.directory.sync();
        continue;
      }
      this.reconcile(intent);
      this.publishReceipt(intent);
      this.removeIntent(intentName);
      this.directory.sync();
    }
  }

  private reconcile(intent: Intent): void {
    const tombstone = this.findDirectory(intent.tombstone_name);
    if (tombstone) {
      this.removePinnedTombstone(intent, tombstone);
      return;
    }
    const original = this.findDirectory(intent.original_name);
    if (!original) throw new NativeJournaledDirectoryDeletionError('Original and tombstone directories are absent without receipt', 'UNCERTAIN');
    const pinned = this.directory.openChild(intent.original_name);
    try {
      this.directory.assertChildIdentity(intent.original_name, pinned);
      pinned.assertIdentity(original);
      assertPinnedIdentity(original, intent.expected);
      const moved = this.directory.moveDirectoryToTombstone(intent.original_name, intent.tombstone_name, pinned);
      if (moved !== 'moved') throw new NativeJournaledDirectoryDeletionError(`Recovery directory move did not complete: ${moved}`, 'UNCERTAIN');
    } finally { pinned.close(); }
    const movedEntry = this.findDirectory(intent.tombstone_name);
    if (!movedEntry) throw new NativeJournaledDirectoryDeletionError('Directory tombstone is not visible after native rename', 'UNCERTAIN');
    this.removePinnedTombstone(intent, movedEntry);
  }

  private finish(intent: Intent): void {
    const tombstone = this.findDirectory(intent.tombstone_name);
    if (!tombstone) throw new NativeJournaledDirectoryDeletionError('Durable directory tombstone is missing', 'UNCERTAIN');
    this.removePinnedTombstone(intent, tombstone);
  }

  private removePinnedTombstone(intent: Intent, metadata: NativeReceiptEntryMetadata): void {
    assertPinnedIdentity(metadata, intent.expected);
    const pinned = this.directory.openChild(intent.tombstone_name);
    try {
      this.directory.assertChildIdentity(intent.tombstone_name, pinned);
      pinned.assertIdentity(metadata);
      const outcome = this.directory.rmdirPinnedTombstone(intent.tombstone_name, pinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDirectoryDeletionError(
          outcome === 'stale'
            ? 'Directory tombstone is non-empty or no longer the pinned directory; preserved for recovery'
            : `Directory tombstone removal is uncertain: ${outcome}`,
          'UNCERTAIN',
        );
      }
    } finally { pinned.close(); }
  }

  private publishReceipt(intent: Intent): void {
    const body: ReceiptBody = { format_version: FORMAT_VERSION, operation_id: intent.operation_id, intent_sha256: intent.intent_sha256, outcome: 'removed' };
    const receipt: Receipt = { ...body, receipt_sha256: digest(canonical(body)) };
    const stage = `${STAGE_PREFIX}${intent.operation_id}-receipt`;
    const destination = `${RECEIPT_PREFIX}${intent.operation_id}.json`;
    writeExclusive(this.directory, stage, canonical(receipt));
    this.directory.publish(stage, destination, true);
    this.directory.sync();
  }

  private removeIntent(name: string): void {
    const pinned = this.directory.openRead(name);
    try {
      this.directory.assertEntryIdentity(name, pinned);
      const outcome = this.directory.unlinkPinned(name, pinned);
      if (outcome !== 'removed') throw new NativeJournaledDirectoryDeletionError(`Directory intent removal uncertain: ${outcome}`, 'UNCERTAIN');
    } finally { pinned.close(); }
  }

  private findDirectory(name: string): NativeReceiptEntryMetadata | null {
    const entry = this.directory.listEntries().find(candidate => candidate.name === name);
    if (!entry) return null;
    if (entry.type !== 'directory') throw new NativeJournaledDirectoryDeletionError('Directory name is occupied by a non-directory entry', 'UNCERTAIN');
    return entry;
  }

  private entryExists(name: string): boolean { return this.directory.listEntries().some(entry => entry.name === name); }
}
