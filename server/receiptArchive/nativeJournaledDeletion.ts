import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './nativeCapability.ts';

const FORMAT_VERSION = 1;
const MAX_INTENT_BYTES = 16 * 1024;
const INTENT_PREFIX = '.re-delete-intent-';
const RECEIPT_PREFIX = '.re-delete-receipt-';
const STAGE_PREFIX = '.re-delete-stage-';

export type NativeJournaledDeletionPhase =
  | 'after_intent_durable'
  | 'after_tombstone_moved'
  | 'after_tombstone_unlinked'
  | 'after_receipt_durable'
  | 'after_intent_unlinked_before_sync'
  | 'after_recovery_complete';

export class NativeJournaledDeletionError extends Error {
  readonly code: 'CORRUPT' | 'LIMIT' | 'UNCERTAIN' | 'LOCKED';

  constructor(message: string, code: NativeJournaledDeletionError['code'], options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeJournaledDeletionError';
    this.code = code;
  }
}

interface ExactIdentity {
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

interface DeleteIntentBody {
  format_version: number;
  operation_id: string;
  original_name: string;
  tombstone_name: string;
  expected: ExactIdentity;
}

interface DeleteIntent extends DeleteIntentBody {
  intent_sha256: string;
}

interface DeleteReceiptBody {
  format_version: number;
  operation_id: string;
  intent_sha256: string;
  outcome: 'removed';
}

interface DeleteReceipt extends DeleteReceiptBody {
  receipt_sha256: string;
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertComponent(name: string): void {
  if (typeof name !== 'string' || name.length < 1 || name.length > 180 ||
      name === '.' || name === '..' || /[\/\\:\u0000-\u001f\u007f]/.test(name) ||
      !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new NativeJournaledDeletionError('Deletion component is invalid', 'CORRUPT');
  }
}

function identityOf(entry: NativeReceiptEntryMetadata): ExactIdentity {
  if (entry.identityVersion !== 3 || (entry.type !== 'file' && entry.type !== 'directory') ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      typeof entry.size64 !== 'bigint' || typeof entry.mtimeSec64 !== 'bigint' ||
      typeof entry.ctimeSec64 !== 'bigint' ||
      entry.dev64 < 0n || entry.ino64 < 0n || entry.size64 < 0n ||
      !Number.isInteger(entry.mtimeNsec) || entry.mtimeNsec < 0 || entry.mtimeNsec >= 1_000_000_000 ||
      !Number.isInteger(entry.ctimeNsec) || entry.ctimeNsec < 0 || entry.ctimeNsec >= 1_000_000_000) {
    throw new NativeJournaledDeletionError('Exact native identity v3 is required for journaled deletion', 'CORRUPT');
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

function parseUnsigned(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  try { return BigInt(value); } catch { return null; }
}

function parseSigned(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^(0|-?[1-9][0-9]*)$/.test(value)) return null;
  try { return BigInt(value); } catch { return null; }
}

function validateIdentity(value: unknown): ExactIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDeletionError('Deletion identity is malformed', 'CORRUPT');
  }
  const item = value as Partial<ExactIdentity>;
  if (item.identity_version !== 3 || (item.type !== 'file' && item.type !== 'directory') ||
      parseUnsigned(item.dev64) === null || parseUnsigned(item.ino64) === null ||
      parseUnsigned(item.size64) === null || parseSigned(item.mtime_sec64) === null ||
      parseSigned(item.ctime_sec64) === null || !Number.isInteger(item.mode) ||
      !Number.isInteger(item.mtime_nsec) || (item.mtime_nsec as number) < 0 ||
      (item.mtime_nsec as number) >= 1_000_000_000 ||
      !Number.isInteger(item.ctime_nsec) || (item.ctime_nsec as number) < 0 ||
      (item.ctime_nsec as number) >= 1_000_000_000) {
    throw new NativeJournaledDeletionError('Deletion identity fields are invalid', 'CORRUPT');
  }
  return item as ExactIdentity;
}

function ctimeAtLeast(actual: NativeReceiptEntryMetadata, expected: ExactIdentity): boolean {
  const actualSec = actual.ctimeSec64;
  const expectedSec = BigInt(expected.ctime_sec64);
  return actualSec > expectedSec ||
    (actualSec === expectedSec && actual.ctimeNsec >= expected.ctime_nsec);
}

function assertSameStableIdentity(
  actual: NativeReceiptEntryMetadata,
  expected: ExactIdentity,
  allowRenameCtime: boolean,
): void {
  if (actual.identityVersion !== 3 || actual.type !== expected.type ||
      actual.dev64 !== BigInt(expected.dev64) || actual.ino64 !== BigInt(expected.ino64) ||
      actual.mode !== expected.mode ||
      (expected.type === 'file' && (actual.size64 !== BigInt(expected.size64) ||
        actual.mtimeSec64 !== BigInt(expected.mtime_sec64) || actual.mtimeNsec !== expected.mtime_nsec)) ||
      (allowRenameCtime ? !ctimeAtLeast(actual, expected) :
        actual.ctimeSec64 !== BigInt(expected.ctime_sec64) || actual.ctimeNsec !== expected.ctime_nsec)) {
    throw new NativeJournaledDeletionError('Pinned entry identity no longer matches the durable intent', 'UNCERTAIN');
  }
}

function encodeCanonical(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function decodeCanonical(bytes: Buffer): unknown {
  if (bytes.length > MAX_INTENT_BYTES) {
    throw new NativeJournaledDeletionError('Deletion intent exceeds its read limit', 'LIMIT');
  }
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new NativeJournaledDeletionError('Deletion intent is not valid UTF-8', 'CORRUPT'); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new NativeJournaledDeletionError('Deletion intent JSON is invalid', 'CORRUPT'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      JSON.stringify(parsed) !== raw) {
    throw new NativeJournaledDeletionError('Deletion intent is not canonical JSON', 'CORRUPT');
  }
  return parsed;
}

function readBounded(directory: NativeReceiptDirectoryCapability, name: string, maxBytes: number): Buffer | null {
  let file: NativeReceiptFileCapability;
  try { file = directory.openRead(name); }
  catch (error) {
    if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    directory.assertEntryIdentity(name, file);
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maxBytes) {
      const chunk = file.read(Math.min(64 * 1024, maxBytes + 1 - total));
      if (chunk.length === 0) break;
      total += chunk.length;
      if (total > maxBytes) throw new NativeJournaledDeletionError('Deletion artifact exceeds its limit', 'LIMIT');
      chunks.push(chunk);
    }
    file.assertUnchanged();
    directory.assertEntryIdentity(name, file);
    return Buffer.concat(chunks, total);
  } finally { file.close(); }
}

function writeExclusive(directory: NativeReceiptDirectoryCapability, name: string, bytes: Buffer): void {
  if (bytes.length > MAX_INTENT_BYTES) throw new NativeJournaledDeletionError('Deletion artifact exceeds its limit', 'LIMIT');
  const file = directory.createExclusive(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
        throw new NativeJournaledDeletionError('Native stage write returned an invalid length', 'UNCERTAIN');
      }
      offset += count;
    }
    file.sync();
  } finally { file.close(); }
}

function validateIntent(value: unknown): DeleteIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDeletionError('Deletion intent is not an object', 'CORRUPT');
  }
  const item = value as Partial<DeleteIntent>;
  if (item.format_version !== FORMAT_VERSION ||
      typeof item.operation_id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.operation_id) ||
      typeof item.original_name !== 'string' || typeof item.tombstone_name !== 'string' ||
      typeof item.intent_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.intent_sha256)) {
    throw new NativeJournaledDeletionError('Deletion intent header is invalid', 'CORRUPT');
  }
  assertComponent(item.original_name);
  assertComponent(item.tombstone_name);
  if (!item.tombstone_name.startsWith('.re-tombstone-') ||
      item.original_name === item.tombstone_name) {
    throw new NativeJournaledDeletionError('Deletion intent tombstone binding is invalid', 'CORRUPT');
  }
  const expected = validateIdentity(item.expected);
  const { intent_sha256, ...body } = item;
  if (sha256(encodeCanonical(body)) !== intent_sha256) {
    throw new NativeJournaledDeletionError('Deletion intent digest mismatch', 'CORRUPT');
  }
  return { ...(body as DeleteIntentBody), expected, intent_sha256 } as DeleteIntent;
}

function validateReceipt(value: unknown, intent: DeleteIntent): DeleteReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeJournaledDeletionError('Deletion receipt is malformed', 'CORRUPT');
  }
  const item = value as Partial<DeleteReceipt>;
  if (item.format_version !== FORMAT_VERSION || item.operation_id !== intent.operation_id ||
      item.intent_sha256 !== intent.intent_sha256 || item.outcome !== 'removed' ||
      typeof item.receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.receipt_sha256)) {
    throw new NativeJournaledDeletionError('Deletion receipt does not bind the intent', 'CORRUPT');
  }
  const { receipt_sha256, ...body } = item;
  if (sha256(encodeCanonical(body)) !== receipt_sha256) {
    throw new NativeJournaledDeletionError('Deletion receipt digest mismatch', 'CORRUPT');
  }
  return item as DeleteReceipt;
}

export class NativeJournaledDeletion {
  private lockHeld = false;

  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly onPhase?: (phase: NativeJournaledDeletionPhase, operationId: string) => void,
  ) {}

  remove(name: string): string {
    assertComponent(name);
    this.acquire();
    let intentDurable = false;
    const operationId = crypto.randomUUID();
    let intent: DeleteIntent | null = null;
    const tombstoneName = `.re-tombstone-${operationId}`;
    const intentName = `${INTENT_PREFIX}${operationId}.json`;
    const receiptName = `${RECEIPT_PREFIX}${operationId}.json`;
    const stageName = `${STAGE_PREFIX}${operationId}`;
    try {
      this.recoverLocked();
      const entry = this.directory.listEntries().find(item => item.name === name);
      if (!entry) throw new NativeJournaledDeletionError('Deletion target is absent', 'UNCERTAIN');
      const expected = identityOf(entry);
      const pinned = this.directory.openRead(name);
      try {
        this.directory.assertEntryIdentity(name, pinned);
        pinned.assertIdentity(entry);
        assertSameStableIdentity(entry, expected, false);
        const body: DeleteIntentBody = {
          format_version: FORMAT_VERSION,
          operation_id: operationId,
          original_name: name,
          tombstone_name: tombstoneName,
          expected,
        };
        intent = {
          ...body,
          intent_sha256: sha256(encodeCanonical(body)),
        };
        writeExclusive(this.directory, stageName, encodeCanonical(intent));
        this.directory.publish(stageName, intentName, true);
        this.directory.sync();
        intentDurable = true;
        this.onPhase?.('after_intent_durable', operationId);
        const moved = this.directory.movePinnedToTombstone(name, tombstoneName, pinned);
        if (moved !== 'moved') {
          throw new NativeJournaledDeletionError(`Pinned move did not complete: ${moved}`, 'UNCERTAIN');
        }
      } finally { pinned.close(); }
      this.onPhase?.('after_tombstone_moved', operationId);
      if (!intent) throw new NativeJournaledDeletionError('Deletion intent was not constructed', 'CORRUPT');
      this.finishTombstone(intent);
      this.onPhase?.('after_tombstone_unlinked', operationId);
      this.publishReceipt(intent, receiptName);
      this.onPhase?.('after_receipt_durable', operationId);
      this.removeIntent(intentName);
      this.onPhase?.('after_intent_unlinked_before_sync', operationId);
      this.directory.sync();
      this.release();
      return operationId;
    } catch (error) {
      if (!intentDurable && this.lockHeld) {
        try { this.release(); } catch { /* retain original failure */ }
      }
      throw error;
    }
  }

  removeDirectory(name: string): string {
    assertComponent(name);
    this.acquire();
    let intentDurable = false;
    const operationId = crypto.randomUUID();
    let intent: DeleteIntent | null = null;
    const tombstoneName = `.re-tombstone-${operationId}`;
    const intentName = `${INTENT_PREFIX}${operationId}.json`;
    const receiptName = `${RECEIPT_PREFIX}${operationId}.json`;
    const stageName = `${STAGE_PREFIX}${operationId}`;
    try {
      this.recoverLocked();
      const entry = this.directory.listEntries().find(item => item.name === name);
      if (!entry || entry.type !== 'directory') {
        throw new NativeJournaledDeletionError('Directory deletion target is absent or not a directory', 'UNCERTAIN');
      }
      const expected = identityOf(entry);
      const pinned = this.directory.openChild(name);
      try {
        this.directory.assertChildIdentity(name, pinned);
        pinned.assertIdentity(entry);
        assertSameStableIdentity(entry, expected, false);
        const body: DeleteIntentBody = {
          format_version: FORMAT_VERSION,
          operation_id: operationId,
          original_name: name,
          tombstone_name: tombstoneName,
          expected,
        };
        intent = { ...body, intent_sha256: sha256(encodeCanonical(body)) };
        writeExclusive(this.directory, stageName, encodeCanonical(intent));
        this.directory.publish(stageName, intentName, true);
        this.directory.sync();
        intentDurable = true;
        this.onPhase?.('after_intent_durable', operationId);
        const moved = this.directory.moveDirectoryToTombstone(name, tombstoneName, pinned);
        if (moved !== 'moved') {
          throw new NativeJournaledDeletionError(`Pinned directory move did not complete: ${moved}`, 'UNCERTAIN');
        }
      } finally { pinned.close(); }
      this.onPhase?.('after_tombstone_moved', operationId);
      if (!intent) throw new NativeJournaledDeletionError('Directory deletion intent was not constructed', 'CORRUPT');
      this.finishDirectoryTombstone(intent);
      this.onPhase?.('after_tombstone_unlinked', operationId);
      this.publishReceipt(intent, receiptName);
      this.onPhase?.('after_receipt_durable', operationId);
      this.removeIntent(intentName);
      this.onPhase?.('after_intent_unlinked_before_sync', operationId);
      this.directory.sync();
      this.release();
      return operationId;
    } catch (error) {
      if (!intentDurable && this.lockHeld) {
        try { this.release(); } catch { /* retain original failure */ }
      }
      throw error;
    }
  }

  recover(): void {
    this.acquire();
    try {
      this.recoverLocked();
      this.release();
      this.onPhase?.('after_recovery_complete', 'recovery');
    } catch (error) { throw error; }
  }

  private acquire(): void {
    if (this.lockHeld) throw new NativeJournaledDeletionError('Deletion lock is already held', 'LOCKED');
    this.directory.assertPrivate();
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

  private recoverLocked(): void {
    const names = this.directory.listEntries()
      .map(item => item.name)
      .filter(name => name.startsWith(INTENT_PREFIX) && name.endsWith('.json'))
      .sort();
    for (const intentName of names) {
      const bytes = readBounded(this.directory, intentName, MAX_INTENT_BYTES);
      if (!bytes) throw new NativeJournaledDeletionError('Deletion intent disappeared during locked recovery', 'UNCERTAIN');
      const intent = validateIntent(decodeCanonical(bytes));
      const expectedIntentName = `${INTENT_PREFIX}${intent.operation_id}.json`;
      if (intentName !== expectedIntentName) {
        throw new NativeJournaledDeletionError('Deletion intent filename does not match its operation ID', 'CORRUPT');
      }
      const receiptName = `${RECEIPT_PREFIX}${intent.operation_id}.json`;
      const receiptBytes = readBounded(this.directory, receiptName, MAX_INTENT_BYTES);
      if (receiptBytes) {
        validateReceipt(decodeCanonical(receiptBytes), intent);
        if (this.entryExists(intent.original_name) || this.entryExists(intent.tombstone_name)) {
          throw new NativeJournaledDeletionError('Receipt exists while a bound target remains present', 'UNCERTAIN');
        }
        this.removeIntent(intentName);
        this.directory.sync();
        continue;
      }
      this.reconcileIntent(intent);
      this.publishReceipt(intent, receiptName);
      this.removeIntent(intentName);
      this.directory.sync();
    }
  }

  private reconcileIntent(intent: DeleteIntent): void {
    if (intent.expected.type === 'directory') {
      this.reconcileDirectoryIntent(intent);
      return;
    }
    const tombstone = this.findEntry(intent.tombstone_name);
    if (tombstone) {
      const pinned = this.directory.openRead(intent.tombstone_name);
      try {
        this.directory.assertEntryIdentity(intent.tombstone_name, pinned);
        assertSameStableIdentity(tombstone, intent.expected, true);
        const outcome = this.directory.unlinkPinnedTombstone(intent.tombstone_name, pinned);
        if (outcome !== 'removed') {
          throw new NativeJournaledDeletionError(`Tombstone unlink did not complete: ${outcome}`, 'UNCERTAIN');
        }
      } finally { pinned.close(); }
      return;
    }

    const original = this.findEntry(intent.original_name);
    if (!original) {
      throw new NativeJournaledDeletionError('Both original and tombstone are absent without a durable receipt', 'UNCERTAIN');
    }
    const pinned = this.directory.openRead(intent.original_name);
    try {
      this.directory.assertEntryIdentity(intent.original_name, pinned);
      pinned.assertIdentity(original);
      assertSameStableIdentity(original, intent.expected, false);
      const moved = this.directory.movePinnedToTombstone(intent.original_name, intent.tombstone_name, pinned);
      if (moved !== 'moved') {
        throw new NativeJournaledDeletionError(`Recovery move did not complete: ${moved}`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }
    const movedEntry = this.findEntry(intent.tombstone_name);
    if (!movedEntry) throw new NativeJournaledDeletionError('Moved tombstone is not visible after native rename', 'UNCERTAIN');
    const tombstonePinned = this.directory.openRead(intent.tombstone_name);
    try {
      this.directory.assertEntryIdentity(intent.tombstone_name, tombstonePinned);
      assertSameStableIdentity(movedEntry, intent.expected, true);
      const outcome = this.directory.unlinkPinnedTombstone(intent.tombstone_name, tombstonePinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDeletionError(`Recovered tombstone unlink did not complete: ${outcome}`, 'UNCERTAIN');
      }
    } finally { tombstonePinned.close(); }
  }

  private reconcileDirectoryIntent(intent: DeleteIntent): void {
    const tombstone = this.findEntry(intent.tombstone_name);
    if (tombstone) {
      if (tombstone.type !== 'directory') {
        throw new NativeJournaledDeletionError('Directory tombstone was replaced by a non-directory', 'UNCERTAIN');
      }
      const pinned = this.directory.openChild(intent.tombstone_name);
      try {
        this.directory.assertChildIdentity(intent.tombstone_name, pinned);
        assertSameStableIdentity(tombstone, intent.expected, true);
        const outcome = this.directory.rmdirPinnedTombstone(intent.tombstone_name, pinned);
        if (outcome !== 'removed') {
          throw new NativeJournaledDeletionError(`Directory tombstone removal did not complete: ${outcome}`, 'UNCERTAIN');
        }
      } finally { pinned.close(); }
      return;
    }

    const original = this.findEntry(intent.original_name);
    if (!original || original.type !== 'directory') {
      throw new NativeJournaledDeletionError('Directory original and tombstone are absent or replaced without a receipt', 'UNCERTAIN');
    }
    const pinned = this.directory.openChild(intent.original_name);
    try {
      this.directory.assertChildIdentity(intent.original_name, pinned);
      pinned.assertIdentity(original);
      assertSameStableIdentity(original, intent.expected, false);
      const moved = this.directory.moveDirectoryToTombstone(intent.original_name, intent.tombstone_name, pinned);
      if (moved !== 'moved') {
        throw new NativeJournaledDeletionError(`Directory recovery move did not complete: ${moved}`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }

    const movedEntry = this.findEntry(intent.tombstone_name);
    if (!movedEntry || movedEntry.type !== 'directory') {
      throw new NativeJournaledDeletionError('Moved directory tombstone is not visible after native rename', 'UNCERTAIN');
    }
    const tombstonePinned = this.directory.openChild(intent.tombstone_name);
    try {
      this.directory.assertChildIdentity(intent.tombstone_name, tombstonePinned);
      assertSameStableIdentity(movedEntry, intent.expected, true);
      const outcome = this.directory.rmdirPinnedTombstone(intent.tombstone_name, tombstonePinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDeletionError(`Recovered directory tombstone removal did not complete: ${outcome}`, 'UNCERTAIN');
      }
    } finally { tombstonePinned.close(); }
  }

  private finishDirectoryTombstone(intent: DeleteIntent): void {
    const tombstone = this.findEntry(intent.tombstone_name);
    if (!tombstone || tombstone.type !== 'directory') {
      throw new NativeJournaledDeletionError('Durable directory tombstone is missing after move', 'UNCERTAIN');
    }
    const pinned = this.directory.openChild(intent.tombstone_name);
    try {
      this.directory.assertChildIdentity(intent.tombstone_name, pinned);
      assertSameStableIdentity(tombstone, intent.expected, true);
      const outcome = this.directory.rmdirPinnedTombstone(intent.tombstone_name, pinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDeletionError(`Directory tombstone removal did not complete: ${outcome}; non-empty directories are preserved`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }
  }

  private finishTombstone(intent: DeleteIntent): void {
    const tombstone = this.findEntry(intent.tombstone_name);
    if (!tombstone) throw new NativeJournaledDeletionError('Durable tombstone is missing after move', 'UNCERTAIN');
    const pinned = this.directory.openRead(intent.tombstone_name);
    try {
      this.directory.assertEntryIdentity(intent.tombstone_name, pinned);
      assertSameStableIdentity(tombstone, intent.expected, true);
      const outcome = this.directory.unlinkPinnedTombstone(intent.tombstone_name, pinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDeletionError(`Tombstone unlink did not complete: ${outcome}`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }
  }

  private publishReceipt(intent: DeleteIntent, receiptName: string): void {
    const body: DeleteReceiptBody = {
      format_version: FORMAT_VERSION,
      operation_id: intent.operation_id,
      intent_sha256: intent.intent_sha256,
      outcome: 'removed',
    };
    const receipt: DeleteReceipt = { ...body, receipt_sha256: sha256(encodeCanonical(body)) };
    const stageName = `${STAGE_PREFIX}${intent.operation_id}-receipt`;
    writeExclusive(this.directory, stageName, encodeCanonical(receipt));
    this.directory.publish(stageName, receiptName, true);
    this.directory.sync();
  }

  private removeIntent(intentName: string): void {
    const pinned = this.directory.openRead(intentName);
    try {
      this.directory.assertEntryIdentity(intentName, pinned);
      const outcome = this.directory.unlinkPinned(intentName, pinned);
      if (outcome !== 'removed') {
        throw new NativeJournaledDeletionError(`Intent removal did not complete: ${outcome}`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }
  }

  private findEntry(name: string): NativeReceiptEntryMetadata | null {
    return this.directory.listEntries().find(item => item.name === name) ?? null;
  }

  private entryExists(name: string): boolean {
    return this.findEntry(name) !== null;
  }
}
