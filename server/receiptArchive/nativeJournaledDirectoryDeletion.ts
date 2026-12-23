import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './nativeCapability.ts';

const PREFIX = '.re-dir-delete-intent-';
const RECEIPT_PREFIX = '.re-dir-delete-receipt-';
const STAGE_PREFIX = '.re-dir-delete-stage-';
const LIMIT = 16 * 1024;

type Phase =
  | 'after_intent_durable'
  | 'after_directory_tombstone_moved'
  | 'after_directory_tombstone_removed'
  | 'after_receipt_durable'
  | 'after_intent_unlinked_before_sync';

type ExactDirectoryIdentity = {
  identity_version: 3;
  type: 'directory';
  dev64: string;
  ino64: string;
  size64: string;
  mode: number;
  mtime_sec64: string;
  mtime_nsec: number;
  ctime_sec64: string;
  ctime_nsec: number;
};

type IntentBody = {
  format_version: 1;
  operation_id: string;
  original_name: string;
  tombstone_name: string;
  expected: ExactDirectoryIdentity;
};
type Intent = IntentBody & { intent_sha256: string };
type ReceiptBody = {
  format_version: 1;
  operation_id: string;
  intent_sha256: string;
  outcome: 'removed';
};
type Receipt = ReceiptBody & { receipt_sha256: string };

export class NativeJournaledDirectoryDeletionError extends Error {
  readonly code: 'CORRUPT' | 'LIMIT' | 'UNCERTAIN' | 'LOCKED' | 'NOT_EMPTY';
  constructor(message: string, code: NativeJournaledDirectoryDeletionError['code']) {
    super(message);
    this.name = 'NativeJournaledDirectoryDeletionError';
    this.code = code;
  }
}

function digest(value: object): string {
  return crypto.createHash('sha256').update(Buffer.from(JSON.stringify(value), 'utf8')).digest('hex');
}
function component(value: string): void {
  if (typeof value !== 'string' || value.length < 1 || value.length > 180 ||
      value === '.' || value === '..' || !/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new NativeJournaledDirectoryDeletionError('Invalid directory component', 'CORRUPT');
  }
}
function exactIdentity(entry: NativeReceiptEntryMetadata): ExactDirectoryIdentity {
  if (entry.identityVersion !== 3 || entry.type !== 'directory' ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      typeof entry.size64 !== 'bigint' || typeof entry.mtimeSec64 !== 'bigint' ||
      typeof entry.ctimeSec64 !== 'bigint' || entry.dev64 < 0n ||
      entry.ino64 < 0n || entry.size64 < 0n ||
      !Number.isInteger(entry.mtimeNsec) || entry.mtimeNsec < 0 || entry.mtimeNsec >= 1_000_000_000 ||
      !Number.isInteger(entry.ctimeNsec) || entry.ctimeNsec < 0 || entry.ctimeNsec >= 1_000_000_000) {
    throw new NativeJournaledDirectoryDeletionError('Exact native directory identity v3 is required', 'CORRUPT');
  }
  return {
    identity_version: 3, type: 'directory',
    dev64: entry.dev64.toString(), ino64: entry.ino64.toString(), size64: entry.size64.toString(),
    mode: entry.mode, mtime_sec64: entry.mtimeSec64.toString(), mtime_nsec: entry.mtimeNsec,
    ctime_sec64: entry.ctimeSec64.toString(), ctime_nsec: entry.ctimeNsec,
  };
}
function parseBigint(value: unknown, signed = false): bigint | null {
  if (typeof value !== 'string' || !(signed ? /^(0|-?[1-9][0-9]*)$/ : /^(0|[1-9][0-9]*)$/).test(value)) return null;
  try { return BigInt(value); } catch { return null; }
}
function validateIdentity(value: unknown): ExactDirectoryIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeJournaledDirectoryDeletionError('Malformed directory identity', 'CORRUPT');
  const item = value as Partial<ExactDirectoryIdentity>;
  if (item.identity_version !== 3 || item.type !== 'directory' ||
      parseBigint(item.dev64) === null || parseBigint(item.ino64) === null ||
      parseBigint(item.size64) === null || parseBigint(item.mtime_sec64, true) === null ||
      parseBigint(item.ctime_sec64, true) === null || !Number.isInteger(item.mode) ||
      !Number.isInteger(item.mtime_nsec) || (item.mtime_nsec as number) < 0 || (item.mtime_nsec as number) >= 1_000_000_000 ||
      !Number.isInteger(item.ctime_nsec) || (item.ctime_nsec as number) < 0 || (item.ctime_nsec as number) >= 1_000_000_000) {
    throw new NativeJournaledDirectoryDeletionError('Invalid directory identity fields', 'CORRUPT');
  }
  return item as ExactDirectoryIdentity;
}
function assertIdentity(actual: NativeReceiptEntryMetadata, expected: ExactDirectoryIdentity, afterRename: boolean): void {
  const csec = BigInt(expected.ctime_sec64);
  const ctimeNotOlder = actual.ctimeSec64 > csec || (actual.ctimeSec64 === csec && actual.ctimeNsec >= expected.ctime_nsec);
  if (actual.identityVersion !== 3 || actual.type !== 'directory' ||
      actual.dev64 !== BigInt(expected.dev64) || actual.ino64 !== BigInt(expected.ino64) ||
      actual.size64 !== BigInt(expected.size64) || actual.mode !== expected.mode ||
      actual.mtimeSec64 !== BigInt(expected.mtime_sec64) || actual.mtimeNsec !== expected.mtime_nsec ||
      (afterRename ? !ctimeNotOlder :
        actual.ctimeSec64 !== csec || actual.ctimeNsec !== expected.ctime_nsec)) {
    throw new NativeJournaledDirectoryDeletionError('Directory identity no longer matches its durable intent', 'UNCERTAIN');
  }
}
function decode(bytes: Buffer): unknown {
  if (bytes.length > LIMIT) throw new NativeJournaledDirectoryDeletionError('Directory journal exceeds size limit', 'LIMIT');
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new NativeJournaledDirectoryDeletionError('Directory journal is not UTF-8', 'CORRUPT'); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new NativeJournaledDirectoryDeletionError('Directory journal JSON is invalid', 'CORRUPT'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || JSON.stringify(parsed) !== raw) {
    throw new NativeJournaledDirectoryDeletionError('Directory journal is not canonical JSON', 'CORRUPT');
  }
  return parsed;
}
function readBounded(parent: NativeReceiptDirectoryCapability, name: string): Buffer | null {
  let file: NativeReceiptFileCapability;
  try { file = parent.openRead(name); }
  catch (error) {
    if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    parent.assertEntryIdentity(name, file);
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= LIMIT) {
      const chunk = file.read(Math.min(64 * 1024, LIMIT + 1 - size));
      if (!chunk.length) break;
      size += chunk.length;
      if (size > LIMIT) throw new NativeJournaledDirectoryDeletionError('Directory journal exceeds size limit', 'LIMIT');
      chunks.push(chunk);
    }
    file.assertUnchanged();
    parent.assertEntryIdentity(name, file);
    return Buffer.concat(chunks, size);
  } finally { file.close(); }
}
function writeExclusive(parent: NativeReceiptDirectoryCapability, name: string, bytes: Buffer): void {
  if (bytes.length > LIMIT) throw new NativeJournaledDirectoryDeletionError('Directory journal exceeds size limit', 'LIMIT');
  const file = parent.createExclusive(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
        throw new NativeJournaledDirectoryDeletionError('Invalid native journal write length', 'UNCERTAIN');
      }
      offset += count;
    }
    file.sync();
  } finally { file.close(); }
}
function validateIntent(value: unknown): Intent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeJournaledDirectoryDeletionError('Malformed directory intent', 'CORRUPT');
  const item = value as Partial<Intent>;
  if (item.format_version !== 1 || typeof item.operation_id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(item.operation_id) || typeof item.original_name !== 'string' ||
      typeof item.tombstone_name !== 'string' || typeof item.intent_sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.intent_sha256)) {
    throw new NativeJournaledDirectoryDeletionError('Invalid directory intent header', 'CORRUPT');
  }
  component(item.original_name); component(item.tombstone_name);
  if (!item.tombstone_name.startsWith('.re-dir-tombstone-') || item.original_name === item.tombstone_name) {
    throw new NativeJournaledDirectoryDeletionError('Invalid directory tombstone binding', 'CORRUPT');
  }
  const expected = validateIdentity(item.expected);
  const { intent_sha256, ...body } = item;
  if (digest(body as object) !== intent_sha256) throw new NativeJournaledDirectoryDeletionError('Directory intent digest mismatch', 'CORRUPT');
  return { ...(body as IntentBody), expected, intent_sha256 } as Intent;
}
function validateReceipt(value: unknown, intent: Intent): Receipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeJournaledDirectoryDeletionError('Malformed directory receipt', 'CORRUPT');
  const item = value as Partial<Receipt>;
  if (item.format_version !== 1 || item.operation_id !== intent.operation_id ||
      item.intent_sha256 !== intent.intent_sha256 || item.outcome !== 'removed' ||
      typeof item.receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.receipt_sha256)) {
    throw new NativeJournaledDirectoryDeletionError('Directory receipt does not bind its intent', 'CORRUPT');
  }
  const { receipt_sha256, ...body } = item;
  if (digest(body as object) !== receipt_sha256) throw new NativeJournaledDirectoryDeletionError('Directory receipt digest mismatch', 'CORRUPT');
  return item as Receipt;
}

/**
 * Journaled, identity-pinned removal of empty directories. It deliberately does
 * not recurse: non-empty directories are retained for explicit reconciliation.
 */
export class NativeJournaledDirectoryDeletion {
  private lockHeld = false;
  constructor(
    private readonly parent: NativeReceiptDirectoryCapability,
    private readonly onPhase?: (phase: Phase, operationId: string) => void,
  ) {}

  remove(name: string): string {
    component(name);
    this.acquire();
    let durable = false;
    const operationId = crypto.randomUUID();
    const tombstone = `.re-dir-tombstone-${operationId}`;
    const intentName = `${PREFIX}${operationId}.json`;
    const receiptName = `${RECEIPT_PREFIX}${operationId}.json`;
    const stage = `${STAGE_PREFIX}${operationId}`;
    try {
      this.recoverLocked();
      const metadata = this.find(name);
      if (!metadata) throw new NativeJournaledDirectoryDeletionError('Directory target is absent', 'UNCERTAIN');
      const expected = exactIdentity(metadata);
      const pinned = this.parent.openChild(name);
      try {
        this.parent.assertChildIdentity(name, pinned);
        pinned.assertIdentity(metadata);
        if (pinned.list().length !== 0) throw new NativeJournaledDirectoryDeletionError('Non-empty directory is preserved', 'NOT_EMPTY');
        const body: IntentBody = { format_version: 1, operation_id: operationId, original_name: name, tombstone_name: tombstone, expected };
        const intent: Intent = { ...body, intent_sha256: digest(body) };
        writeExclusive(this.parent, stage, Buffer.from(JSON.stringify(intent), 'utf8'));
        this.parent.publish(stage, intentName, true);
        // Publication may already have changed the namespace even if the following
        // fsync reports an error. Keep the transaction fence on every ambiguous result.
        durable = true;
        this.parent.sync();
        this.onPhase?.('after_intent_durable', operationId);
        const moved = this.parent.moveDirectoryToTombstone(name, tombstone, pinned);
        if (moved !== 'moved') throw new NativeJournaledDirectoryDeletionError(`Directory tombstone move: ${moved}`, 'UNCERTAIN');
      } finally { pinned.close(); }
      this.onPhase?.('after_directory_tombstone_moved', operationId);
      this.finish(intentName, receiptName);
      this.release();
      return operationId;
    } catch (error) {
      if (!durable && this.lockHeld) { try { this.release(); } catch { /* preserve original error */ } }
      throw error;
    }
  }

  recover(): void {
    this.acquire();
    try { this.recoverLocked(); this.release(); }
    catch (error) { throw error; }
  }

  private acquire(): void {
    if (this.lockHeld) throw new NativeJournaledDirectoryDeletionError('Directory deletion lock already held', 'LOCKED');
    this.parent.assertPrivate();
    this.parent.lockExclusive();
    this.lockHeld = true;
    this.parent.assertLocked();
  }
  private release(): void {
    if (!this.lockHeld) return;
    this.parent.assertLocked();
    this.parent.unlock();
    this.lockHeld = false;
  }
  private find(name: string): NativeReceiptEntryMetadata | null {
    return this.parent.listEntries().find(entry => entry.name === name) ?? null;
  }
  private removeIntent(name: string): void {
    const file = this.parent.openRead(name);
    try {
      this.parent.assertEntryIdentity(name, file);
      if (this.parent.unlinkPinned(name, file) !== 'removed') {
        throw new NativeJournaledDirectoryDeletionError('Directory intent unlink is uncertain', 'UNCERTAIN');
      }
    } finally { file.close(); }
  }
  private publishReceipt(intent: Intent, receiptName: string): void {
    const body: ReceiptBody = { format_version: 1, operation_id: intent.operation_id, intent_sha256: intent.intent_sha256, outcome: 'removed' };
    const receipt: Receipt = { ...body, receipt_sha256: digest(body) };
    const stage = `${STAGE_PREFIX}${intent.operation_id}-receipt`;
    writeExclusive(this.parent, stage, Buffer.from(JSON.stringify(receipt), 'utf8'));
    this.parent.publish(stage, receiptName, true);
    this.parent.sync();
    this.onPhase?.('after_receipt_durable', intent.operation_id);
  }
  private finish(intentName: string, receiptName: string): void {
    const bytes = readBounded(this.parent, intentName);
    if (!bytes) throw new NativeJournaledDirectoryDeletionError('Directory intent disappeared', 'UNCERTAIN');
    const intent = validateIntent(decode(bytes));
    if (this.find(intent.original_name)) {
      throw new NativeJournaledDirectoryDeletionError('Original name reappeared while its tombstone is pending; preserving both', 'UNCERTAIN');
    }
    const tombstone = this.find(intent.tombstone_name);
    if (!tombstone) throw new NativeJournaledDirectoryDeletionError('Directory tombstone is absent', 'UNCERTAIN');
    const pinned = this.parent.openChild(intent.tombstone_name);
    try {
      this.parent.assertChildIdentity(intent.tombstone_name, pinned);
      assertIdentity(tombstone, intent.expected, true);
      if (pinned.list().length !== 0) throw new NativeJournaledDirectoryDeletionError('Tombstone became non-empty; preserving it', 'NOT_EMPTY');
      const outcome = this.parent.rmdirPinnedTombstone(intent.tombstone_name, pinned);
      if (outcome !== 'removed') throw new NativeJournaledDirectoryDeletionError(`Directory tombstone removal: ${outcome}`, 'UNCERTAIN');
    } finally { pinned.close(); }
    this.onPhase?.('after_directory_tombstone_removed', intent.operation_id);
    this.publishReceipt(intent, receiptName);
    this.removeIntent(intentName);
    this.onPhase?.('after_intent_unlinked_before_sync', intent.operation_id);
    this.parent.sync();
  }
  private recoverLocked(): void {
    const intents = this.parent.listEntries().map(entry => entry.name)
      .filter(name => name.startsWith(PREFIX) && name.endsWith('.json')).sort();
    for (const intentName of intents) {
      const bytes = readBounded(this.parent, intentName);
      if (!bytes) throw new NativeJournaledDirectoryDeletionError('Directory intent disappeared during recovery', 'UNCERTAIN');
      const intent = validateIntent(decode(bytes));
      if (intentName !== `${PREFIX}${intent.operation_id}.json`) throw new NativeJournaledDirectoryDeletionError('Directory intent filename mismatch', 'CORRUPT');
      const receiptName = `${RECEIPT_PREFIX}${intent.operation_id}.json`;
      const receiptBytes = readBounded(this.parent, receiptName);
      if (receiptBytes) {
        validateReceipt(decode(receiptBytes), intent);
        if (this.find(intent.original_name) || this.find(intent.tombstone_name)) {
          throw new NativeJournaledDirectoryDeletionError('Directory receipt conflicts with a remaining target', 'UNCERTAIN');
        }
        this.removeIntent(intentName);
        this.parent.sync();
        continue;
      }
      if (!this.find(intent.tombstone_name)) {
        const original = this.find(intent.original_name);
        if (!original) throw new NativeJournaledDirectoryDeletionError('Original and tombstone absent without receipt', 'UNCERTAIN');
        const pinnedOriginal = this.parent.openChild(intent.original_name);
        try {
          this.parent.assertChildIdentity(intent.original_name, pinnedOriginal);
          pinnedOriginal.assertIdentity(original);
          assertIdentity(original, intent.expected, false);
          if (pinnedOriginal.list().length !== 0) throw new NativeJournaledDirectoryDeletionError('Original directory is no longer empty; preserving it', 'NOT_EMPTY');
          const moved = this.parent.moveDirectoryToTombstone(intent.original_name, intent.tombstone_name, pinnedOriginal);
          if (moved !== 'moved') throw new NativeJournaledDirectoryDeletionError(`Recovery directory move: ${moved}`, 'UNCERTAIN');
        } finally { pinnedOriginal.close(); }
      }
      this.finish(intentName, receiptName);
    }
  }
}
