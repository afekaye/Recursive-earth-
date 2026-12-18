import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptFileCapability,
} from './receiptArchive/nativeCapability.ts';

const JOURNAL_NAME = 're-store-transaction.json';
const FORMAT_VERSION = 4;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 64 * 1024;
const MAX_TRANSACTION_BYTES = 512 * 1024 * 1024;

export type NativeStoreTransactionPhase =
  | 'after_stage_created'
  | 'after_stage_write'
  | 'after_stage_file_sync'
  | 'after_stage_closed'
  | 'after_journal_published'
  | 'after_intent_directory_synced'
  | 'after_intent_durable'
  | 'after_target_renamed'
  | 'after_target_directory_synced'
  | 'after_source_directory_synced'
  | 'after_target_published'
  | 'after_targets_root_synced'
  | 'after_targets_synced'
  | 'after_target_verified'
  | 'after_journal_unlinked'
  | 'after_journal_directory_synced'
  | 'after_journal_removed';

export interface NativeStoreTransactionEntry {
  name: string;
  bytes: Buffer;
  directory?: string;
}

interface JournalDirectoryIdentity { dev: string; ino: string; mountId: string; }

interface JournalEntry {
  directory_id: string;
  name: string;
  stage_name: string;
  sha256: string;
  byte_length: number;
}

interface TransactionJournal {
  format_version: number;
  transaction_id: string;
  created_at: string;
  boot_id: string;
  entries: JournalEntry[];
  directory_identities: Record<string, JournalDirectoryIdentity>;
  journal_sha256: string;
}

export class NativeStoreTransactionError extends Error {
  readonly code: 'CORRUPT' | 'LIMIT' | 'UNCERTAIN' | 'LOCKED' | 'EXDEV';

  constructor(message: string, code: NativeStoreTransactionError['code'], options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeStoreTransactionError';
    this.code = code;
  }
}

type BootIdentityReader = () => string;

function currentBootId(readBootIdentity: BootIdentityReader = () =>
  readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')): string {
  try {
    const bootId = readBootIdentity().trim().toLowerCase();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(bootId)) {
      throw new Error('boot_id_format_invalid');
    }
    return bootId;
  } catch (error) {
    throw new NativeStoreTransactionError(
      'Kernel boot identity is unavailable or malformed; transaction commit/recovery is uncertain and must fail closed',
      'UNCERTAIN',
      { cause: error },
    );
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

function writeStage(
  directory: NativeReceiptDirectoryCapability,
  name: string,
  bytes: Buffer,
  onPhase?: (phase: NativeStoreTransactionPhase, index?: number) => void,
  index?: number,
): void {
  const file = directory.createExclusive(name, 0o600);
  try {
    onPhase?.('after_stage_created', index);
    let offset = 0;
    while (offset < bytes.length) {
      const written = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) {
        throw new Error('Transaction stage write returned an invalid byte count');
      }
      offset += written;
      onPhase?.('after_stage_write', index);
    }
    file.sync();
    onPhase?.('after_stage_file_sync', index);
  } finally {
    file.close();
    onPhase?.('after_stage_closed', index);
  }
}

function validateJournal(value: unknown): TransactionJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeStoreTransactionError('Store transaction journal is not an object', 'CORRUPT');
  }
  const item = value as Partial<TransactionJournal>;
  if (item.format_version === 1 || item.format_version === 2 || item.format_version === 3) {
    throw new NativeStoreTransactionError('Legacy transaction journal has no persistent mount identity binding; preserve it for owner-directed reconciliation and do not replay automatically', 'UNCERTAIN');
  }
  if (item.format_version !== FORMAT_VERSION ||
      typeof item.transaction_id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.transaction_id) ||
      typeof item.created_at !== 'string' || !Number.isFinite(Date.parse(item.created_at)) ||
      typeof item.boot_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item.boot_id) ||
      !Array.isArray(item.entries) || item.entries.length < 1 || item.entries.length > 8 ||
      !item.directory_identities || typeof item.directory_identities !== 'object' || Array.isArray(item.directory_identities)) {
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
    if (typeof entry.directory_id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(entry.directory_id) ||
        !Object.prototype.hasOwnProperty.call(item.directory_identities, entry.directory_id)) {
      throw new NativeStoreTransactionError('Store transaction journal directory binding is invalid', 'CORRUPT');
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
  if (!Object.prototype.hasOwnProperty.call(item.directory_identities, 'store')) {
    throw new NativeStoreTransactionError('Store transaction journal omits its root directory identity', 'CORRUPT');
  }
  for (const [directoryId, identity] of Object.entries(item.directory_identities)) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(directoryId) || !identity ||
        typeof identity.dev !== 'string' || !/^[0-9]{1,20}$/.test(identity.dev) ||
        typeof identity.ino !== 'string' || !/^[0-9]{1,20}$/.test(identity.ino) ||
        typeof identity.mountId !== 'string' || !/^[0-9]{1,20}$/.test(identity.mountId)) {
      throw new NativeStoreTransactionError('Store transaction journal directory identity is invalid', 'CORRUPT');
    }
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

  private readonly targetDirectories: Record<string, NativeReceiptDirectoryCapability>;

  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly onPhase?: (phase: NativeStoreTransactionPhase, index?: number) => void,
    targetDirectories: Record<string, NativeReceiptDirectoryCapability> = {},
    private readonly bootIdentityReader: BootIdentityReader = () =>
      readFileSync('/proc/sys/kernel/random/boot_id', 'utf8'),
  ) {
    this.targetDirectories = { store: directory, ...targetDirectories };
  }

  private getTargetDirectory(directoryId: string): NativeReceiptDirectoryCapability {
    if (!Object.prototype.hasOwnProperty.call(this.targetDirectories, directoryId)) {
      throw new NativeStoreTransactionError(`Transaction references unavailable directory ${directoryId}`, 'CORRUPT');
    }
    return this.targetDirectories[directoryId];
  }

  private captureDirectoryIdentities(entries: Array<{ directory?: string }>): Record<string, JournalDirectoryIdentity> {
    const identities: Record<string, JournalDirectoryIdentity> = Object.create(null);
    identities.store = this.directory.identity();
    for (const entry of entries) {
      const directoryId = entry.directory ?? 'store';
      if (!Object.prototype.hasOwnProperty.call(identities, directoryId)) {
        identities[directoryId] = this.getTargetDirectory(directoryId).identity();
      }
    }
    return identities;
  }

  private assertPublicationDevices(entries: Array<{ directory?: string }>): void {
    const sourceIdentity = this.directory.identity();
    const checked = new Set<string>();
    for (const entry of entries) {
      const directoryId = entry.directory ?? 'store';
      if (checked.has(directoryId)) continue;
      checked.add(directoryId);
      const targetIdentity = this.getTargetDirectory(directoryId).identity();
      if (targetIdentity.dev !== sourceIdentity.dev || targetIdentity.mountId !== sourceIdentity.mountId) {
        throw new NativeStoreTransactionError(
          `Transaction target directory ${directoryId} is on a different device or mount; refusing before staging or durable intent publication`,
          'EXDEV',
        );
      }
    }
  }

  private assertJournalDirectoryIdentities(journal: TransactionJournal): void {
    for (const [directoryId, expected] of Object.entries(journal.directory_identities)) {
      const actual = this.getTargetDirectory(directoryId).identity();
      if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.mountId !== expected.mountId) {
        throw new NativeStoreTransactionError(`Transaction directory ${directoryId} device, inode, or mount identity changed across restart; recovery is blocked and evidence is preserved`, 'UNCERTAIN');
      }
    }
  }

  private syncTargetDirectories(entries: JournalEntry[]): void {
    const targets = new Set(entries.map(entry => this.getTargetDirectory(entry.directory_id)));
    for (const target of targets) {
      if (target !== this.directory) target.sync();
    }
  }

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
    let totalBytes = 0;
    for (const entry of entries) {
      assertComponent(entry.name);
      const directoryId = entry.directory ?? 'store';
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(directoryId)) {
        throw new NativeStoreTransactionError('Store transaction directory binding is invalid', 'LIMIT');
      }
      this.getTargetDirectory(directoryId);
      if (entry.name === JOURNAL_NAME || entry.name.startsWith('.re-store-stage-') ||
          names.has(entry.name) || !Buffer.isBuffer(entry.bytes) || entry.bytes.length > MAX_FILE_BYTES) {
        throw new NativeStoreTransactionError('Store transaction entry is invalid', 'LIMIT');
      }
      names.add(entry.name);
      totalBytes += entry.bytes.length;
      if (totalBytes > MAX_TRANSACTION_BYTES) {
        throw new NativeStoreTransactionError('Store transaction exceeds its aggregate byte budget', 'LIMIT');
      }
    }

    this.acquire();
    let intentDurable = false;
    try {
      this.recoverLocked();
      const transactionId = crypto.randomUUID();
      // Do not create staged artifacts for destinations that already contain
      // the exact requested generation. This keeps idempotent/no-op commits
      // from accumulating unreferenced stage files.
      const pendingEntries = entries.filter((entry) => {
        const targetDirectory = this.getTargetDirectory(entry.directory ?? 'store');
        const current = readBounded(targetDirectory, entry.name, MAX_FILE_BYTES);
        return !current || current.length !== entry.bytes.length || sha256(current) !== sha256(entry.bytes);
      });
      if (pendingEntries.length === 0) {
        this.release();
        return transactionId;
      }
      // Establish boot continuity before creating any stage or durable intent.
      // Missing kernel boot identity is a hard fail-closed condition.
      const bootId = currentBootId(this.bootIdentityReader);
      // All staged files live in the journal directory. Reject a target on a
      // different device or mount before creating stages or publishing intent.
      this.assertPublicationDevices(pendingEntries);
      const journalEntries: JournalEntry[] = pendingEntries.map((entry, index) => ({
        directory_id: entry.directory ?? 'store',
        name: entry.name,
        stage_name: `.re-store-stage-${transactionId}-${index}`,
        sha256: sha256(entry.bytes),
        byte_length: entry.bytes.length,
      }));

      for (let index = 0; index < pendingEntries.length; index += 1) {
        writeStage(this.directory, journalEntries[index].stage_name, pendingEntries[index].bytes, this.onPhase, index);
      }

      const journalBody = {
        format_version: FORMAT_VERSION,
        transaction_id: transactionId,
        created_at: new Date().toISOString(),
        boot_id: bootId,
        entries: journalEntries,
        directory_identities: this.captureDirectoryIdentities(pendingEntries),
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
      writeStage(this.directory, journalStage, journalBytes, this.onPhase, pendingEntries.length);
      this.publishStage(journalStage, JOURNAL_NAME, this.directory, false);
      this.onPhase?.('after_journal_published');
      // Publication makes the intent visible. From this point onward, even a
      // failed directory fsync is an uncertain outcome: retain the lock and
      // let fresh-process recovery decide whether the journal survived.
      intentDurable = true;
      this.directory.sync();
      this.onPhase?.('after_intent_directory_synced');
      this.onPhase?.('after_intent_durable');

      for (let index = 0; index < journalEntries.length; index += 1) {
        this.publishEntryIfNeeded(journalEntries[index], index);
        this.onPhase?.('after_target_published', index);
      }
      this.syncTargetDirectories(journalEntries);
      // Sync target directories before the journal directory so a cross-dir
      // rename cannot become durable at the source before its destination.
      this.directory.sync();
      this.onPhase?.('after_targets_root_synced');
      this.onPhase?.('after_targets_synced');
      this.verifyTargets(journalEntries);
      this.directory.unlink(JOURNAL_NAME);
      this.onPhase?.('after_journal_unlinked');
      this.directory.sync();
      this.onPhase?.('after_journal_directory_synced');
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

  private publishStage(
    stageName: string,
    destinationName: string,
    targetDirectory: NativeReceiptDirectoryCapability,
    noReplace: boolean,
  ): void {
    let staged: NativeReceiptFileCapability | null = null;
    try {
      staged = this.directory.openRead(stageName);
      this.directory.assertEntryIdentity(stageName, staged);
      this.directory.publishFileBetween(stageName, staged, targetDirectory, destinationName, noReplace);
    } finally {
      if (staged) staged.close();
    }
  }

  private publishEntryIfNeeded(entry: JournalEntry, index?: number): void {
    const targetDirectory = this.getTargetDirectory(entry.directory_id);
    const current = readBounded(targetDirectory, entry.name, MAX_FILE_BYTES);
    if (current && current.length === entry.byte_length && sha256(current) === entry.sha256) return;

    const staged = readBounded(this.directory, entry.stage_name, MAX_FILE_BYTES);
    if (!staged || staged.length !== entry.byte_length || sha256(staged) !== entry.sha256) {
      throw new NativeStoreTransactionError(
        `Transaction ${entry.name} is uncertain: neither the destination nor its staged bytes match the durable intent`,
        'UNCERTAIN',
      );
    }
    this.publishStage(entry.stage_name, entry.name, targetDirectory, false);
    this.onPhase?.('after_target_renamed', index);
    targetDirectory.sync();
    this.onPhase?.('after_target_directory_synced', index);
    if (targetDirectory !== this.directory) {
      this.directory.sync();
      this.onPhase?.('after_source_directory_synced', index);
    }
  }

  private verifyTargets(entries: JournalEntry[]): void {
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const targetDirectory = this.getTargetDirectory(entry.directory_id);
      const current = readBounded(targetDirectory, entry.name, MAX_FILE_BYTES);
      if (!current || current.length !== entry.byte_length || sha256(current) !== entry.sha256) {
        throw new NativeStoreTransactionError(
          `Transaction destination ${entry.name} failed post-publication digest verification`,
          'UNCERTAIN',
        );
      }
      this.onPhase?.('after_target_verified', index);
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
    if (journal.boot_id !== currentBootId(this.bootIdentityReader)) {
      throw new NativeStoreTransactionError('Transaction journal belongs to a different kernel boot; recovery is UNCERTAIN and all evidence is preserved', 'UNCERTAIN');
    }
    this.assertJournalDirectoryIdentities(journal);
    for (let index = 0; index < journal.entries.length; index += 1) {
      this.publishEntryIfNeeded(journal.entries[index], index);
    }
    this.syncTargetDirectories(journal.entries);
    this.directory.sync();
    this.verifyTargets(journal.entries);
    this.directory.unlink(JOURNAL_NAME);
    this.onPhase?.('after_journal_unlinked');
    this.directory.sync();
    this.onPhase?.('after_journal_directory_synced');
    this.onPhase?.('after_journal_removed');
  }
}
