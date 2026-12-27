import fs from 'node:fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import type { NativeReceiptDirectoryCapability, NativeReceiptEntryMetadata } from './receiptArchive/nativeCapability.ts';
import type { NativeStoreTransactionCoordinator } from './nativeStoreTransactionCoordinator.ts';
import { removePinnedDirectoryTree } from './receiptArchive/nativeDirectoryCleanup.ts';
import { publishNativeBackupFile, readNativeBackupFile, quarantineNativeBackupFile } from './receiptArchive/nativeBackupOperations.ts';
import type {
  AuditArchiveStatus,
  AuditLogEntry,
  BackupImportDiff,
  BackupManifest,
  BackupRecordCounts,
  BackupTriggerKind,
  BackupVerificationCheck,
  BackupVerificationReport,
  CheckpointConflictReport,
  DescendantApp,
  DisplacedCheckpointArchiveMeta,
  EncryptedBackupBundle,
  PrimaryEcosystemId,
  QuarantinedFileInfo,
  RecoinWallet,
  UcreCreationDna,
} from '../src/types/recursiveEarth.ts';

const SAFE_BACKUP_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_MANUAL_BACKUPS = 50;
const MAX_PREOP_BACKUPS = 80;
export const MAX_BACKUP_COMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_PLAINTEXT_BYTES = 128 * 1024 * 1024;

/**
 * Open and read a local backup archive without following a final-component
 * symlink. The opened descriptor is the only source of bytes; fstat before
 * and after the bounded read detects replacement-in-place or concurrent
 * modification while the archive is being consumed.
 */
function readRegularFileNoFollow(filePath: string, maxBytes = MAX_BACKUP_COMPRESSED_BYTES): Buffer {
  const noFollow = fs.constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number') {
    throw new Error('Safe no-follow archive opening is unavailable on this platform.');
  }

  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile()) {
      throw new Error('Backup archive is not a regular file.');
    }
    if (before.size < 0 || before.size > maxBytes) {
      throw new Error(`Archive exceeds bounded read limit (${before.size} bytes).`);
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new Error(`Archive exceeds bounded read limit (${totalBytes} bytes).`);
      }
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }

    const contents = Buffer.concat(chunks, totalBytes);
    const after = fs.fstatSync(fd);
    if (
      !after.isFile() ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      contents.length !== after.size
    ) {
      throw new Error('Backup archive changed while being read.');
    }
    return contents;
  } finally {
    fs.closeSync(fd);
  }
}

export function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hashFileSha256Sync(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export interface AtomicWriteIntent {
  /** Stable across retries of the same logical operation; never a temp-file name. */
  operationId: string;
  expectedSha256: string;
  expectedBytes: number;
}

export interface AtomicWriteOptions {
  intent?: AtomicWriteIntent;
}

export type AtomicWriteReconciliation =
  | { outcome: 'MATCHING_PUBLISHED'; operationId: string; sha256: string; bytes: number; device: number; inode: number }
  | { outcome: 'ABSENT'; operationId: string }
  | { outcome: 'CONFLICTING_CONTENT'; operationId: string; actualSha256: string; actualBytes: number }
  | { outcome: 'NON_REGULAR_OR_UNSAFE'; operationId: string; reason: string; code?: string }
  | { outcome: 'UNREADABLE_OR_UNCERTAIN'; operationId: string; reason: string; code?: string };

export interface AtomicWriteFileResult {
  published: true;
  directorySync: 'confirmed';
  operationId?: string;
  expectedSha256?: string;
  expectedBytes?: number;
  directoryCloseDiagnostic?: {
    name: string;
    message: string;
    code?: string;
  };
}

export class AtomicWriteCommitUncertainError extends Error {
  readonly code = 'COMMIT_UNCERTAIN';
  readonly phase: 'directory-open' | 'directory-fsync' | 'directory-fsync-unsupported';
  readonly cleanupError?: unknown;
  readonly intent?: Readonly<AtomicWriteIntent>;

  constructor(
    targetPath: string,
    cause: unknown,
    phase: 'directory-open' | 'directory-fsync' | 'directory-fsync-unsupported',
    cleanupError?: unknown,
    intent?: AtomicWriteIntent
  ) {
    super(
      `Atomic file rename published ${targetPath}, but directory durability could not be confirmed during ${phase}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause }
    );
    this.name = 'AtomicWriteCommitUncertainError';
    this.phase = phase;
    this.cleanupError = cleanupError;
    this.intent = intent ? Object.freeze({ ...intent }) : undefined;
  }
}

/**
 * Independently classify the current target without following its final
 * symlink. This verifies bytes on the opened inode only; it does not prove
 * directory-entry durability or authorize a retry.
 */
export function reconcileAtomicWrite(
  targetPath: string,
  intent: AtomicWriteIntent
): AtomicWriteReconciliation {
  const operationId = intent?.operationId;
  if (
    typeof operationId !== 'string' ||
    operationId.length < 1 ||
    operationId.length > 200 ||
    !/^[A-Za-z0-9._:-]+$/.test(operationId) ||
    !/^[a-f0-9]{64}$/.test(intent.expectedSha256) ||
    !Number.isSafeInteger(intent.expectedBytes) ||
    intent.expectedBytes < 0
  ) {
    throw new Error('Invalid atomic-write reconciliation intent.');
  }

  const noFollow = fs.constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number') {
    return { outcome: 'UNREADABLE_OR_UNCERTAIN', operationId, reason: 'Safe no-follow target opening is unavailable on this platform.' };
  }

  let fd: number;
  try {
    fd = fs.openSync(targetPath, fs.constants.O_RDONLY | noFollow);
  } catch (error) {
    const value = error as NodeJS.ErrnoException;
    if (value.code === 'ENOENT') return { outcome: 'ABSENT', operationId };
    if (value.code === 'ELOOP' || value.code === 'EISDIR' || value.code === 'ENOTDIR') {
      return { outcome: 'NON_REGULAR_OR_UNSAFE', operationId, reason: value.message, code: value.code };
    }
    return { outcome: 'UNREADABLE_OR_UNCERTAIN', operationId, reason: value.message, ...(value.code ? { code: value.code } : {}) };
  }

  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile()) {
      return { outcome: 'NON_REGULAR_OR_UNSAFE', operationId, reason: 'Target is not a regular file.' };
    }
    if (before.size !== intent.expectedBytes) {
      return { outcome: 'CONFLICTING_CONTENT', operationId, actualSha256: '', actualBytes: before.size };
    }

    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      total += bytesRead;
      if (total > intent.expectedBytes) {
        return { outcome: 'CONFLICTING_CONTENT', operationId, actualSha256: '', actualBytes: total };
      }
      hash.update(chunk.subarray(0, bytesRead));
    }
    const actualSha256 = hash.digest('hex');
    const after = fs.fstatSync(fd);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      total !== after.size
    ) {
      return { outcome: 'UNREADABLE_OR_UNCERTAIN', operationId, reason: 'Target changed during descriptor-pinned readback.' };
    }
    if (total !== intent.expectedBytes || actualSha256 !== intent.expectedSha256) {
      return { outcome: 'CONFLICTING_CONTENT', operationId, actualSha256, actualBytes: total };
    }
    return {
      outcome: 'MATCHING_PUBLISHED',
      operationId,
      sha256: actualSha256,
      bytes: total,
      device: Number(after.dev),
      inode: Number(after.ino),
    };
  } catch (error) {
    const value = error as NodeJS.ErrnoException;
    return { outcome: 'UNREADABLE_OR_UNCERTAIN', operationId, reason: value.message, ...(value.code ? { code: value.code } : {}) };
  } finally {
    try { fs.closeSync(fd); } catch { /* Readback result is already classified; close is not a commit barrier. */ }
  }
}

function atomicWriteErrorDiagnostic(error: unknown): {
  name: string;
  message: string;
  code?: string;
} {
  const value = error as NodeJS.ErrnoException;
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : String(error),
    ...(typeof value?.code === 'string' ? { code: value.code } : {}),
  };
}

export function atomicWriteFile(targetPath: string, content: string | Buffer, options: AtomicWriteOptions = {}): AtomicWriteFileResult {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `${base}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
  );
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
  const intent = options.intent;
  if (intent && (typeof intent.operationId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(intent.operationId) || intent.expectedSha256 !== sha256Hex(buf) || intent.expectedBytes !== buf.length)) {
    throw new Error('Atomic-write intent does not match the exact content bytes.');
  }

  let fd: number | null = null;
  let renamed = false;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    let offset = 0;
    while (offset < buf.length) {
      const written = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) throw new Error('Atomic file write made no progress');
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    fs.renameSync(tmpPath, targetPath);
    renamed = true;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Preserve the original pre-publication failure.
      }
    }
    if (!renamed) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Preserve the original failure and leave cleanup evidence for inspection.
      }
    }
    throw err;
  }

  // Rename is the publication point. Directory-open and directory-fsync
  // failures are separate phases: an EISDIR from open is never treated as an
  // unsupported fsync result. Every unconfirmed post-rename barrier is typed
  // as commit uncertainty so callers must reconcile before retrying.
  let dirFd: number;
  try {
    dirFd = fs.openSync(dir, 'r');
  } catch (err) {
    throw new AtomicWriteCommitUncertainError(targetPath, err, 'directory-open', undefined, intent);
  }

  let syncError: unknown;
  let unsupportedSync = false;
  try {
    fs.fsyncSync(dirFd);
  } catch (err) {
    syncError = err;
    const code = (err as NodeJS.ErrnoException)?.code;
    const unsupportedDirectorySyncCodes = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EISDIR']);
    unsupportedSync = unsupportedDirectorySyncCodes.has(code || '');
  }

  if (syncError) {
    let closeError: unknown;
    try {
      fs.closeSync(dirFd);
    } catch (err) {
      closeError = err;
    }
    throw new AtomicWriteCommitUncertainError(
      targetPath,
      syncError,
      unsupportedSync ? 'directory-fsync-unsupported' : 'directory-fsync',
      closeError,
      intent
    );
  }

  let directoryCloseDiagnostic: AtomicWriteFileResult['directoryCloseDiagnostic'];
  try {
    fs.closeSync(dirFd);
  } catch (err) {
    // The directory fsync barrier completed. Preserve close failure as a
    // structured diagnostic without misreporting the published write as
    // durability-uncertain or prompting a blind retry.
    directoryCloseDiagnostic = atomicWriteErrorDiagnostic(err);
  }

  return {
    published: true,
    directorySync: 'confirmed',
    ...(intent ? { operationId: intent.operationId, expectedSha256: intent.expectedSha256, expectedBytes: intent.expectedBytes } : {}),
    ...(directoryCloseDiagnostic ? { directoryCloseDiagnostic } : {}),
  };
}

export function computeStateRecordCounts(state: unknown): BackupRecordCounts {
  const s = (state && typeof state === 'object' ? state : {}) as Record<string, unknown>;
  const arr = (key: string): unknown[] => (Array.isArray(s[key]) ? (s[key] as unknown[]) : []);
  const descendants = arr('descendants');
  let versionHistoryTotal = 0;
  for (const item of descendants) {
    if (item && typeof item === 'object') {
      const vh = (item as Record<string, unknown>).version_history;
      if (Array.isArray(vh)) {
        versionHistoryTotal += vh.length;
      }
    }
  }
  return {
    users: arr('users').length,
    sectors: arr('sectors').length,
    descendants: descendants.length,
    version_history_total: versionHistoryTotal,
    ucre_records: arr('ucre_records').length,
    recoin_wallets: arr('recoin_wallets').length,
    recoin_ledger: arr('recoin_ledger').length,
    ecosystem_checkpoints: arr('ecosystem_checkpoints').length,
    audit_logs: arr('audit_logs').length,
    quantum_experiments: arr('quantum_experiments').length,
    afekaye_sessions: arr('afekaye_sessions').length,
  };
}

export function hasValidBackupStructure(state: unknown): {
  ok: boolean;
  errors: string[];
  counts: BackupRecordCounts | null;
} {
  const errors: string[] = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, errors: ['Root JSON payload is not an object.'], counts: null };
  }
  const s = state as Record<string, unknown>;

  if (!Array.isArray(s.users) || s.users.length === 0) {
    errors.push('users must be a non-empty array.');
  } else {
    const hasOwner = s.users.some(
      (u) =>
        u &&
        typeof u === 'object' &&
        (u as Record<string, unknown>).role === 'owner' &&
        typeof (u as Record<string, unknown>).email === 'string' &&
        String((u as Record<string, unknown>).email).includes('@')
    );
    if (!hasOwner) {
      errors.push('users array does not contain a valid Original Owner record.');
    }
  }

  if (!s.policies || typeof s.policies !== 'object' || Array.isArray(s.policies)) {
    errors.push('policies configuration object is missing or invalid.');
  }

  if (!Array.isArray(s.sectors) || s.sectors.length === 0) {
    errors.push('sectors must be a non-empty array.');
  }

  if (!Array.isArray(s.descendants)) {
    errors.push('descendants must be an array.');
  } else {
    for (let i = 0; i < s.descendants.length; i++) {
      const d = s.descendants[i] as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') {
        errors.push(`descendants[${i}] is not an object.`);
        continue;
      }
      if (typeof d.id !== 'string' || !d.id) {
        errors.push(`descendants[${i}] is missing id.`);
      }
      if (typeof d.version !== 'string' || !d.version) {
        errors.push(`descendants[${i}] is missing version.`);
      }
      if (!Array.isArray(d.version_history) || d.version_history.length === 0) {
        errors.push(`descendants[${i}] (${String(d.id || 'unknown')}) has missing/empty version_history.`);
      }
      if (!Array.isArray(d.lineage_path) || d.lineage_path.length === 0) {
        errors.push(`descendants[${i}] (${String(d.id || 'unknown')}) has missing/empty lineage_path.`);
      }
    }
  }

  if (!Array.isArray(s.audit_logs)) {
    errors.push('audit_logs must be an array.');
  }
  if (s.ucre_records !== undefined && !Array.isArray(s.ucre_records)) {
    errors.push('ucre_records must be an array when present.');
  }
  if (s.recoin_wallets !== undefined && !Array.isArray(s.recoin_wallets)) {
    errors.push('recoin_wallets must be an array when present.');
  }
  if (s.recoin_ledger !== undefined && !Array.isArray(s.recoin_ledger)) {
    errors.push('recoin_ledger must be an array when present.');
  }

  return {
    ok: errors.length === 0,
    errors,
    counts: computeStateRecordCounts(state),
  };
}

export function quarantineCorruptFile(
  dataFile: string,
  quarantineDir: string,
  reason: string,
  native?: {
    sourceDirectory: NativeReceiptDirectoryCapability;
    quarantineDirectory: NativeReceiptDirectoryCapability;
  }
): QuarantinedFileInfo | null {
  const sourceName = path.basename(dataFile);
  if (native) {
    const entries = native.sourceDirectory.list();
    if (!entries.includes(sourceName)) return null;
    const now = new Date().toISOString();
    const suffix = crypto.randomBytes(3).toString('hex');
    const filename = `state-corrupt-${now.replace(/[:.]/g, '-')}-${suffix}.json`;
    const rawBuf = quarantineNativeBackupFile(
      native.sourceDirectory, sourceName, native.quarantineDirectory, filename,
      MAX_BACKUP_PLAINTEXT_BYTES,
    );
    const info: QuarantinedFileInfo = {
      filename,
      quarantined_at: now,
      reason,
      size_bytes: rawBuf.length,
      sha256: sha256Hex(rawBuf),
    };
    publishNativeBackupFile(
      native.quarantineDirectory,
      `${filename}.meta.json`,
      Buffer.from(JSON.stringify({ ...info, original_path: dataFile }, null, 2)),
      0o600,
      true,
    );
    return info;
  }

  if (!fs.existsSync(dataFile)) return null;
  fs.mkdirSync(quarantineDir, { recursive: true });
  const now = new Date().toISOString();
  const suffix = crypto.randomBytes(3).toString('hex');
  const filename = `state-corrupt-${now.replace(/[:.]/g, '-')}-${suffix}.json`;
  const destPath = path.join(quarantineDir, filename);
  const rawBuf = fs.readFileSync(dataFile);
  const digest = sha256Hex(rawBuf);

  try {
    fs.renameSync(dataFile, destPath);
  } catch {
    // Legacy non-native mode only: copy safely first, then remove corrupt source.
    atomicWriteFile(destPath, rawBuf);
    fs.unlinkSync(dataFile);
  }

  const info: QuarantinedFileInfo = {
    filename,
    quarantined_at: now,
    reason,
    size_bytes: rawBuf.length,
    sha256: digest,
  };
  atomicWriteFile(
    path.join(quarantineDir, `${filename}.meta.json`),
    JSON.stringify({ ...info, original_path: dataFile }, null, 2)
  );
  return info;
}

export function listQuarantinedFiles(
  quarantineDir: string,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): QuarantinedFileInfo[] {
  if (nativeTransactions) {
    return nativeTransactions.runWithConsistentReadSnapshot(() =>
      listQuarantinedFiles(quarantineDir, nativeDirectory),
    );
  }
  if (!nativeDirectory && !fs.existsSync(quarantineDir)) return [];
  const entries = nativeDirectory ? nativeDirectory.list() : fs.readdirSync(quarantineDir);
  const results: QuarantinedFileInfo[] = [];

  for (const name of entries) {
    if (!name.endsWith('.meta.json')) continue;
    try {
      const parsed = JSON.parse(
        nativeDirectory ? readNativeBackupFile(nativeDirectory, name, 1024 * 1024).toString('utf-8') : fs.readFileSync(path.join(quarantineDir, name), 'utf-8')
      ) as Partial<QuarantinedFileInfo>;
      if (parsed && typeof parsed.filename === 'string') {
        results.push({
          filename: parsed.filename,
          quarantined_at: String(parsed.quarantined_at || ''),
          reason: String(parsed.reason || 'Corrupted local state file quarantined.'),
          size_bytes: Number(parsed.size_bytes || 0),
          sha256: String(parsed.sha256 || ''),
        });
      }
    } catch {
      // Ignore unreadable quarantine metadata
    }
  }

  return results.sort((a, b) => (a.quarantined_at < b.quarantined_at ? 1 : -1));
}

function pruneBackups(
  backupDir: string,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): void {
  const manifests = listBackupManifests(backupDir, nativeDirectory, nativeTransactions);
  const manuals = manifests.filter((m) => m.trigger === 'manual_owner');
  const preOps = manifests.filter((m) => m.trigger !== 'manual_owner');
  const staleManifests = [
    ...(manuals.length > MAX_MANUAL_BACKUPS ? manuals.slice(MAX_MANUAL_BACKUPS) : []),
    ...(preOps.length > MAX_PREOP_BACKUPS ? preOps.slice(MAX_PREOP_BACKUPS) : []),
  ];

  if (nativeDirectory) {
    // Keep archive + manifest paired under one pinned v2 transaction. If either
    // sidecar is missing or identity changes, retain the recovery point and fail closed.
    if (!nativeTransactions) return;
    for (const stale of staleManifests) {
      if (!SAFE_BACKUP_ID_REGEX.test(stale.id) ||
          typeof stale.archive_filename !== 'string' ||
          path.basename(stale.archive_filename) !== stale.archive_filename ||
          !/^[A-Za-z0-9._-]{1,180}\\.json\\.gz$/.test(stale.archive_filename)) {
        throw new Error('Native backup retention encountered an unsafe manifest identity.');
      }
      const entries = nativeDirectory.listEntries();
      const archive = entries.find(entry => entry.name === stale.archive_filename);
      const manifestName = `${stale.id}.manifest.json`;
      const manifest = entries.find(entry => entry.name === manifestName);
      if (!archive || archive.type !== 'file' || !manifest || manifest.type !== 'file') {
        throw new Error(`Native backup retention refuses to delete incomplete recovery pair ${stale.id}.`);
      }
      nativeTransactions.commitWithRemovals([], [
        { name: archive.name, expected: archive },
        { name: manifest.name, expected: manifest },
      ]);
    }
    return;
  }

  const removeManifest = (m: BackupManifest) => {
    try {
      const archivePath = path.join(backupDir, m.archive_filename);
      const manifestPath = path.join(backupDir, `${m.id}.manifest.json`);
      if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
    } catch {
      // Legacy non-native retention cleanup is best-effort.
    }
  };
  for (const stale of staleManifests) removeManifest(stale);
}

export function createBackupBundle(params: {
  state: unknown;
  trigger: BackupTriggerKind;
  actorEmail: string;
  backupDir: string;
  reason: string;
  note?: string | null;
  preOperationAction?: string | null;
  nativeDirectory?: NativeReceiptDirectoryCapability;
  nativeTransactions?: NativeStoreTransactionCoordinator;
}): BackupManifest {
  const { state, trigger, actorEmail, backupDir, reason, note = null, preOperationAction = null, nativeDirectory, nativeTransactions } = params;
  if (!nativeDirectory) fs.mkdirSync(backupDir, { recursive: true });

  const now = new Date().toISOString();
  const safeTs = now.replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(3).toString('hex');
  const id = `bk_${safeTs}_${trigger}_${rand}`;
  const archiveFilename = `${id}.json.gz`;

  const rawJson = JSON.stringify(state, null, 2);
  const rawBuf = Buffer.from(rawJson, 'utf-8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });

  const manifest: BackupManifest = {
    id,
    created_at: now,
    trigger,
    actor_email: actorEmail,
    reason,
    note: note && note.trim() ? note.trim() : null,
    pre_operation_action: preOperationAction,
    archive_filename: archiveFilename,
    raw_bytes: rawBuf.length,
    compressed_bytes: gzBuf.length,
    state_sha256: sha256Hex(rawBuf),
    archive_sha256: sha256Hex(gzBuf),
    counts: computeStateRecordCounts(state),
    last_verified_at: null,
    last_verification: null,
  };

  if (gzBuf.length > MAX_BACKUP_COMPRESSED_BYTES || rawBuf.length > MAX_BACKUP_PLAINTEXT_BYTES) {
    throw new Error(
      `Backup exceeds configured size limits (compressed=${gzBuf.length}, plaintext=${rawBuf.length}).`
    );
  }

  const archivePath = path.join(backupDir, archiveFilename);
  const manifestPath = path.join(backupDir, `${id}.manifest.json`);
  if (nativeDirectory && nativeTransactions) {
    nativeTransactions.commit([
      { name: archiveFilename, bytes: gzBuf },
      { name: `${id}.manifest.json`, bytes: Buffer.from(JSON.stringify(manifest, null, 2)) },
    ]);
  } else if (nativeDirectory) {
    publishNativeBackupFile(nativeDirectory, archiveFilename, gzBuf, 0o600, true);
    publishNativeBackupFile(nativeDirectory, `${id}.manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), 0o600, true);
  } else {
    atomicWriteFile(archivePath, gzBuf);
    atomicWriteFile(manifestPath, JSON.stringify(manifest, null, 2));
  }

  // A backup is not publishable and retention must not run until the exact
  // on-disk archive + manifest pair has passed the independent restore verifier.
  const verification = verifyBackupRestorability(id, backupDir, nativeDirectory, nativeTransactions);
  if (!verification.valid_and_recoverable) {
    throw new Error(
      `New backup ${id} failed read-back verification: ${verification.errors.join('; ') || 'unknown verification failure'}`
    );
  }

  manifest.last_verified_at = verification.verified_at;
  manifest.last_verification = verification;
  if (nativeDirectory && nativeTransactions) {
    nativeTransactions.commit([{ name: `${id}.manifest.json`, bytes: Buffer.from(JSON.stringify(manifest, null, 2)) }]);
  } else if (nativeDirectory) {
    // Compatibility path for callers that have not yet adopted the shared coordinator.
    publishNativeBackupFile(nativeDirectory, `${id}.manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), 0o600, false);
  } else {
    atomicWriteFile(manifestPath, JSON.stringify(manifest, null, 2));
  }

  const publishedVerification = verifyBackupRestorability(id, backupDir, nativeDirectory, nativeTransactions);
  if (!publishedVerification.valid_and_recoverable) {
    throw new Error(
      `New backup ${id} failed post-manifest publication verification: ${publishedVerification.errors.join('; ') || 'unknown verification failure'}`
    );
  }

  // Retention is deliberately last: a failed publication cannot prune recovery points.
  pruneBackups(backupDir, nativeDirectory, nativeTransactions);
  return manifest;
}

export function listBackupManifests(
  backupDir: string,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): BackupManifest[] {
  if (nativeTransactions) {
    return nativeTransactions.runWithConsistentReadSnapshot(() =>
      listBackupManifests(backupDir, nativeDirectory),
    );
  }
  if (!nativeDirectory && !fs.existsSync(backupDir)) return [];
  const entries = nativeDirectory ? nativeDirectory.list() : fs.readdirSync(backupDir);
  const manifests: BackupManifest[] = [];

  for (const name of entries) {
    if (!name.endsWith('.manifest.json')) continue;
    try {
      const parsed = JSON.parse(
        nativeDirectory ? readNativeBackupFile(nativeDirectory, name, 1024 * 1024).toString('utf-8') : fs.readFileSync(path.join(backupDir, name), 'utf-8')
      ) as BackupManifest;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.archive_filename === 'string') {
        manifests.push(parsed);
      }
    } catch {
      // Skip malformed manifest sidecars without affecting others
    }
  }

  return manifests.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export function verifyBackupRestorability(
  backupId: string,
  backupDir: string,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
  skipManifestUpdate = false,
): BackupVerificationReport {
  const verifiedAt = new Date().toISOString();
  const checks: BackupVerificationCheck[] = [];
  const errors: string[] = [];

  let manifestOk = false;
  let archiveExists = false;
  let archiveChecksumOk = false;
  let decompressOk = false;
  let stateChecksumOk = false;
  let jsonParseOk = false;
  let tmpdirRoundtripOk = false;
  let structureInvariantsOk = false;
  let countsMatchManifest = false;
  let reconstructedCounts: BackupRecordCounts | null = null;
  let manifest: BackupManifest | null = null;

  if (!SAFE_BACKUP_ID_REGEX.test(backupId)) {
    errors.push('Invalid backup ID format.');
    return {
      backup_id: backupId,
      verified_at: verifiedAt,
      valid_and_recoverable: false,
      manifest_ok: false,
      archive_exists: false,
      archive_checksum_ok: false,
      decompress_ok: false,
      state_checksum_ok: false,
      json_parse_ok: false,
      tmpdir_roundtrip_ok: false,
      structure_invariants_ok: false,
      counts_match_manifest: false,
      reconstructed_counts: null,
      checks: [{ name: 'backup_id', passed: false, detail: 'Rejected unsafe backup identifier.' }],
      errors,
    };
  }

  if (nativeTransactions && !skipManifestUpdate) {
    if (!nativeDirectory) {
      throw new Error('Native backup verification requires its retained directory capability.');
    }
    // The manifest and archive must be read from one cross-domain snapshot.
    // Persist verification metadata only after releasing that read fence, using
    // a compare-and-swap against the exact manifest bytes observed afterward.
    const report = nativeTransactions.runWithConsistentReadSnapshot(() =>
      verifyBackupRestorability(backupId, backupDir, nativeDirectory, undefined, true),
    );
    const manifestName = `${backupId}.manifest.json`;
    const currentBytes = nativeTransactions.runWithConsistentReadSnapshot(() =>
      nativeDirectory.list().includes(manifestName)
        ? readNativeBackupFile(nativeDirectory, manifestName, 1024 * 1024)
        : null,
    );
    if (currentBytes) {
      const currentManifest = JSON.parse(currentBytes.toString('utf8')) as BackupManifest;
      if (currentManifest.id === backupId) {
        const updatedManifest: BackupManifest = {
          ...currentManifest,
          last_verified_at: report.verified_at,
          last_verification: report,
        };
        nativeTransactions.commit([{
          name: manifestName,
          bytes: Buffer.from(JSON.stringify(updatedManifest, null, 2)),
          expectedCurrentSha256: sha256Hex(currentBytes),
        }]);
      }
    }
    return report;
  }

  const manifestName = `${backupId}.manifest.json`;
  const manifestPath = path.join(backupDir, manifestName);
  try {
    if (nativeDirectory ? !nativeDirectory.list().includes(manifestName) : !fs.existsSync(manifestPath)) {
      throw new Error('Manifest sidecar file does not exist.');
    }
    const parsedManifest = JSON.parse(nativeDirectory ? readNativeBackupFile(nativeDirectory, manifestName, 1024 * 1024).toString('utf-8') : fs.readFileSync(manifestPath, 'utf-8')) as BackupManifest;
    if (
      !parsedManifest ||
      parsedManifest.id !== backupId ||
      !parsedManifest.archive_filename ||
      !parsedManifest.archive_sha256 ||
      !parsedManifest.state_sha256 ||
      !Number.isSafeInteger(parsedManifest.raw_bytes) ||
      parsedManifest.raw_bytes < 0 ||
      parsedManifest.raw_bytes > MAX_BACKUP_PLAINTEXT_BYTES ||
      !Number.isSafeInteger(parsedManifest.compressed_bytes) ||
      parsedManifest.compressed_bytes < 0 ||
      parsedManifest.compressed_bytes > MAX_BACKUP_COMPRESSED_BYTES
    ) {
      throw new Error('Manifest sidecar is missing required checksum or archive fields.');
    }
    manifest = parsedManifest;
    manifestOk = true;
    checks.push({
      name: 'manifest_read',
      passed: true,
      detail: `Loaded manifest ${manifest.id} (${manifest.trigger}).`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to read manifest.';
    errors.push(msg);
    checks.push({ name: 'manifest_read', passed: false, detail: msg });
  }

  let gzBuf: Buffer | null = null;
  if (manifest) {
    const safeArchiveName = path.basename(manifest.archive_filename);
    const archivePath = path.join(backupDir, safeArchiveName);
    if (safeArchiveName !== manifest.archive_filename) {
      const msg = `Archive file ${manifest.archive_filename} is not a canonical backup filename.`;
      errors.push(msg);
      checks.push({ name: 'archive_exists', passed: false, detail: msg });
    } else {
      try {
        gzBuf = nativeDirectory ? readNativeBackupFile(nativeDirectory, safeArchiveName, MAX_BACKUP_COMPRESSED_BYTES) : readRegularFileNoFollow(archivePath);
        archiveExists = true;
        checks.push({
          name: 'archive_exists',
          passed: true,
          detail: `Archive ${safeArchiveName} opened as a stable regular file.`,
        });
        checks.push({
          name: 'archive_size_limit',
          passed: true,
          detail: `Archive size ${gzBuf.length} bytes is within the compressed-size limit.`,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const msg = `Unable to safely open backup archive: ${detail}`;
        errors.push(msg);
        checks.push({ name: 'archive_exists', passed: false, detail: msg });
        if (detail.includes('compressed-size limit')) {
          checks.push({ name: 'archive_size_limit', passed: false, detail });
        }
      }

      const actualArchiveSha = gzBuf ? sha256Hex(gzBuf) : '';
      if (gzBuf && actualArchiveSha === manifest.archive_sha256) {
        archiveChecksumOk = true;
        checks.push({
          name: 'archive_sha256',
          passed: true,
          detail: `Archive SHA-256 verified (${actualArchiveSha.slice(0, 12)}...).`,
        });
      } else if (gzBuf) {
        const msg = `Archive SHA-256 mismatch: expected ${manifest.archive_sha256}, got ${actualArchiveSha}.`;
        errors.push(msg);
        checks.push({ name: 'archive_sha256', passed: false, detail: msg });
      } else {
        checks.push({ name: 'archive_sha256', passed: false, detail: 'Archive bytes were not safely opened.' });
      }
    }
  }

  let rawBuf: Buffer | null = null;
  if (gzBuf && archiveChecksumOk && manifest) {
    try {
      rawBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: MAX_BACKUP_PLAINTEXT_BYTES });
      if (rawBuf.length !== manifest.raw_bytes) {
        throw new Error(
          `Decompressed byte count mismatch: expected ${manifest.raw_bytes}, got ${rawBuf.length}.`
        );
      }
      decompressOk = true;
      checks.push({
        name: 'gzip_decompress',
        passed: true,
        detail: `Decompressed ${gzBuf.length} bytes to ${rawBuf.length} bytes.`,
      });
    } catch (err) {
      const msg = `Gzip decompression failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      errors.push(msg);
      checks.push({ name: 'gzip_decompress', passed: false, detail: msg });
    }
  }

  if (rawBuf && manifest) {
    const actualStateSha = sha256Hex(rawBuf);
    if (actualStateSha === manifest.state_sha256) {
      stateChecksumOk = true;
      checks.push({
        name: 'state_sha256',
        passed: true,
        detail: `Decompressed state SHA-256 verified (${actualStateSha.slice(0, 12)}...).`,
      });
    } else {
      const msg = `State SHA-256 mismatch: expected ${manifest.state_sha256}, got ${actualStateSha}.`;
      errors.push(msg);
      checks.push({ name: 'state_sha256', passed: false, detail: msg });
    }
  }

  let parsedState: unknown = null;
  if (rawBuf && stateChecksumOk) {
    try {
      parsedState = JSON.parse(rawBuf.toString('utf-8'));
      jsonParseOk = true;
      checks.push({
        name: 'json_parse',
        passed: true,
        detail: 'Decompressed JSON parsed cleanly.',
      });
    } catch (err) {
      const msg = `JSON parse failed: ${err instanceof Error ? err.message : 'invalid JSON'}`;
      errors.push(msg);
      checks.push({ name: 'json_parse', passed: false, detail: msg });
    }
  }

  // Isolated temporary-directory atomic reconstruction round-trip test
  if (jsonParseOk && parsedState !== null) {
    let tmpDir: string | null = null;
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-verify-'));
      const tmpTarget = path.join(tmpDir, 'restored-state.json');
      const reSerialized = JSON.stringify(parsedState, null, 2);
      atomicWriteFile(tmpTarget, reSerialized);
      const readBackText = fs.readFileSync(tmpTarget, 'utf-8');
      const reparsed = JSON.parse(readBackText) as unknown;
      if (sha256Hex(readBackText) !== sha256Hex(reSerialized)) {
        throw new Error('Isolated tmpdir write/read digest mismatch.');
      }
      parsedState = reparsed;
      tmpdirRoundtripOk = true;
      checks.push({
        name: 'isolated_tmpdir_reconstruction',
        passed: true,
        detail: 'Atomic write + read + re-parse round-trip passed in isolated temp directory.',
      });
    } catch (err) {
      const msg = `Isolated reconstruction test failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      errors.push(msg);
      checks.push({ name: 'isolated_tmpdir_reconstruction', passed: false, detail: msg });
    } finally {
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Ignore temp dir cleanup error
        }
      }
    }
  }

  if (tmpdirRoundtripOk && parsedState !== null) {
    const structCheck = hasValidBackupStructure(parsedState);
    reconstructedCounts = structCheck.counts;
    structureInvariantsOk = structCheck.ok;
    if (structCheck.ok) {
      checks.push({
        name: 'structure_invariants',
        passed: true,
        detail: 'Owner account, sectors, descendants (version_history & lineage_path), and ledger invariants passed.',
      });
    } else {
      errors.push(...structCheck.errors);
      checks.push({
        name: 'structure_invariants',
        passed: false,
        detail: structCheck.errors.join(' | '),
      });
    }

    if (manifest && reconstructedCounts) {
      const m = manifest.counts;
      const r = reconstructedCounts;
      countsMatchManifest =
        m.users === r.users &&
        m.sectors === r.sectors &&
        m.descendants === r.descendants &&
        m.version_history_total === r.version_history_total &&
        m.ucre_records === r.ucre_records &&
        m.recoin_wallets === r.recoin_wallets &&
        m.recoin_ledger === r.recoin_ledger &&
        m.ecosystem_checkpoints === r.ecosystem_checkpoints &&
        m.audit_logs === r.audit_logs;
      if (countsMatchManifest) {
        checks.push({
          name: 'counts_match_manifest',
          passed: true,
          detail: `Counts verified (${r.users} users, ${r.descendants} descendants, ${r.version_history_total} versions, ${r.ucre_records} UCRE, ${r.recoin_wallets} wallets).`,
        });
      } else {
        const msg = 'Reconstructed record counts do not match manifest counts.';
        errors.push(msg);
        checks.push({ name: 'counts_match_manifest', passed: false, detail: msg });
      }
    }
  }

  const validAndRecoverable =
    manifestOk &&
    archiveExists &&
    archiveChecksumOk &&
    decompressOk &&
    stateChecksumOk &&
    jsonParseOk &&
    tmpdirRoundtripOk &&
    structureInvariantsOk &&
    countsMatchManifest;

  const report: BackupVerificationReport = {
    backup_id: backupId,
    verified_at: verifiedAt,
    valid_and_recoverable: validAndRecoverable,
    manifest_ok: manifestOk,
    archive_exists: archiveExists,
    archive_checksum_ok: archiveChecksumOk,
    decompress_ok: decompressOk,
    state_checksum_ok: stateChecksumOk,
    json_parse_ok: jsonParseOk,
    tmpdir_roundtrip_ok: tmpdirRoundtripOk,
    structure_invariants_ok: structureInvariantsOk,
    counts_match_manifest: countsMatchManifest,
    reconstructed_counts: reconstructedCounts,
    checks,
    errors,
  };

  const manifestEntryExists = manifest && (
    nativeDirectory
      ? nativeDirectory.list().includes(manifestName)
      : fs.existsSync(manifestPath)
  );
  if (manifest && manifestEntryExists && !skipManifestUpdate) {
    const updatedManifest: BackupManifest = {
      ...manifest,
      last_verified_at: verifiedAt,
      last_verification: report,
    };
    if (nativeDirectory && nativeTransactions) {
      nativeTransactions.commit([{ name: manifestName, bytes: Buffer.from(JSON.stringify(updatedManifest, null, 2)) }]);
    } else if (nativeDirectory) {
      // Do not silently downgrade native verification metadata persistence to pathname I/O.
      publishNativeBackupFile(nativeDirectory, manifestName, Buffer.from(JSON.stringify(updatedManifest, null, 2)), 0o600, false);
    } else {
      try {
        atomicWriteFile(manifestPath, JSON.stringify(updatedManifest, null, 2));
      } catch {
        // Legacy pathname mode preserves its historical best-effort metadata update.
      }
    }
  }

  return report;
}

export function readVerifiedBackupState<T>(
  backupId: string,
  backupDir: string,
  validateState: (obj: unknown) => obj is T,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): { state: T; report: BackupVerificationReport } | null {
  const report = verifyBackupRestorability(backupId, backupDir, nativeDirectory, nativeTransactions);
  if (!report.valid_and_recoverable) return null;
  const consumePinnedGeneration = (): { state: T; report: BackupVerificationReport } | null => {
    const manifestPath = path.join(backupDir, `${backupId}.manifest.json`);
    const manifest = JSON.parse(nativeDirectory
      ? readNativeBackupFile(nativeDirectory, `${backupId}.manifest.json`, 1024 * 1024).toString('utf-8')
      : fs.readFileSync(manifestPath, 'utf-8')) as BackupManifest;
    if (path.basename(manifest.archive_filename) !== manifest.archive_filename) return null;
    let archiveBytes: Buffer;
    try {
      archiveBytes = nativeDirectory
        ? readNativeBackupFile(nativeDirectory, manifest.archive_filename, MAX_BACKUP_COMPRESSED_BYTES)
        : readRegularFileNoFollow(path.join(backupDir, manifest.archive_filename));
    } catch {
      return null;
    }
    // Verification and consumption are separate opens. Re-check the digest on
    // the bytes from the consumption descriptor so a pathname swap between
    // those operations cannot substitute an unverified payload.
    if (sha256Hex(archiveBytes) !== manifest.archive_sha256) return null;
    const rawBuf = zlib.gunzipSync(archiveBytes, { maxOutputLength: MAX_BACKUP_PLAINTEXT_BYTES });
    if (rawBuf.length !== manifest.raw_bytes || sha256Hex(rawBuf) !== manifest.state_sha256) return null;
    const parsed = JSON.parse(rawBuf.toString('utf-8')) as unknown;
    if (!validateState(parsed)) return null;
    return { state: parsed, report };
  };
  return nativeTransactions
    ? nativeTransactions.runWithConsistentReadSnapshot(consumePinnedGeneration)
    : consumePinnedGeneration();
}

export function recoverStateFromBackups<T>(params: {
  lastGoodFile: string;
  backupDir: string;
  validateState: (obj: unknown) => obj is T;
  nativeDirectory?: NativeReceiptDirectoryCapability;
  nativeStoreDirectory?: NativeReceiptDirectoryCapability;
  nativeBackupTransactions?: NativeStoreTransactionCoordinator;
}): {
  recoveredState: T;
  source: 'last_good' | 'backup_archive';
  backupId: string | null;
  verification: BackupVerificationReport | null;
} | null {
  const { lastGoodFile, backupDir, validateState, nativeDirectory, nativeStoreDirectory, nativeBackupTransactions } = params;

  const readLastGood = (): {
    recoveredState: T;
    source: 'last_good';
    backupId: null;
    verification: null;
  } | null => {
    const lastGoodName = path.basename(lastGoodFile);
    const lastGoodExists = nativeStoreDirectory
      ? nativeStoreDirectory.list().includes(lastGoodName)
      : fs.existsSync(lastGoodFile);
    if (!lastGoodExists) return null;
    try {
      const raw = nativeStoreDirectory
        ? readNativeBackupFile(nativeStoreDirectory, lastGoodName, MAX_BACKUP_PLAINTEXT_BYTES).toString('utf-8')
        : fs.readFileSync(lastGoodFile, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      const struct = hasValidBackupStructure(parsed);
      if (struct.ok && validateState(parsed)) {
        return {
          recoveredState: parsed,
          source: 'last_good',
          backupId: null,
          verification: null,
        };
      }
    } catch {
      // Fall through to verified gzip backup archives
    }
    return null;
  };
  const recoveredLastGood = nativeBackupTransactions
    ? nativeBackupTransactions.runWithConsistentReadSnapshot(readLastGood)
    : readLastGood();
  if (recoveredLastGood) return recoveredLastGood;

  // Recovery must enumerate manifests through the retained directory capability in native mode.
  // A pathname fallback here would bypass the descriptor-relative backup namespace.
  const manifests = listBackupManifests(backupDir, nativeDirectory, nativeBackupTransactions);
  for (const m of manifests) {
    try {
      const loaded = readVerifiedBackupState(m.id, backupDir, validateState, nativeDirectory, nativeBackupTransactions);
      if (loaded) {
        return {
          recoveredState: loaded.state,
          source: 'backup_archive',
          backupId: m.id,
          verification: loaded.report,
        };
      }
    } catch {
      // Try older archive
    }
  }

  return null;
}

// -----------------------------------------------------------------------------
// Stage 1A-2: Encrypted Off-Host Backup Export & Isolated Import Verification
// -----------------------------------------------------------------------------
export const ENCRYPTED_BACKUP_FORMAT = 'recursive-earth-encrypted-backup-v1' as const;
export const ENCRYPTED_BACKUP_SCHEMA_VERSION = '1.0.0' as const;
export const MIN_RECOVERY_PASSPHRASE_LENGTH = 12;
export const MAX_IMPORT_RAW_INPUT_BYTES = 64 * 1024 * 1024;
export const MAX_IMPORT_CIPHERTEXT_BYTES = 48 * 1024 * 1024;
export const MAX_IMPORT_PLAINTEXT_BYTES = 128 * 1024 * 1024;
export const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  key_len: 32,
} as const;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function cleanupAbandonedStagingDirs(params: {
  stagingRootDir: string;
  activeStageDirs?: Set<string>;
  maxAgeMs?: number;
  stagingDirectoryCapability?: NativeReceiptDirectoryCapability;
}): { cleanedCount: number; cleanedDirs: string[]; errors: string[] } {
  const { stagingRootDir, activeStageDirs, maxAgeMs = 0, stagingDirectoryCapability } = params;
  const resolvedRoot = path.resolve(stagingRootDir);
  if (stagingDirectoryCapability) {
    stagingDirectoryCapability.assertPrivate();
    const nowMs = Date.now();
    const cleanedDirs: string[] = [];
    const errors: string[] = [];
    for (const entry of stagingDirectoryCapability.listEntries()) {
      const candidatePath = path.join(resolvedRoot, entry.name);
      if (activeStageDirs?.has(candidatePath)) continue;
      if (entry.type !== 'directory') {
        errors.push(`Refusing abandoned staging entry with type ${entry.type}: ${entry.name}`);
        continue;
      }
      if (maxAgeMs > 0 && nowMs - entry.mtimeMs < maxAgeMs) continue;
      try {
        removePinnedDirectoryTree(stagingDirectoryCapability, entry.name, entry);
        cleanedDirs.push(candidatePath);
      } catch (error) {
        errors.push(`Unable to remove abandoned staging dir ${entry.name}: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }
    return { cleanedCount: cleanedDirs.length, cleanedDirs, errors };
  }
  if (!fs.existsSync(resolvedRoot)) {
    return { cleanedCount: 0, cleanedDirs: [], errors: [] };
  }

  const nowMs = Date.now();
  const normalizedActive = new Set<string>();
  if (activeStageDirs) {
    for (const dir of activeStageDirs) {
      normalizedActive.add(path.resolve(dir));
    }
  }

  const cleanedDirs: string[] = [];
  const errors: string[] = [];
  const entries = fs.readdirSync(resolvedRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('re-import-stage-')) {
      continue;
    }
    const candidatePath = path.resolve(resolvedRoot, entry.name);
    if (!candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
      continue;
    }
    if (normalizedActive.has(candidatePath)) {
      continue;
    }
    try {
      const stat = fs.lstatSync(candidatePath);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        continue;
      }
      if (maxAgeMs > 0 && nowMs - stat.mtimeMs < maxAgeMs) {
        continue;
      }
      fs.rmSync(candidatePath, { recursive: true, force: true });
      cleanedDirs.push(candidatePath);
    } catch (err) {
      errors.push(
        `Unable to remove abandoned staging dir ${entry.name}: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    }
  }

  return { cleanedCount: cleanedDirs.length, cleanedDirs, errors };
}

const FORBIDDEN_EXPORT_KEY_REGEX =
  /^(active_?session_?tokens?|session_?tokens?|api_?keys?|gemini_?api_?key|service_?role_?key|supabase_?service_?role_?key|supabase_?anon_?key|signing_?secrets?|vault_?secrets?|server_?credentials|access_?tokens?|refresh_?tokens?|private_?keys?|env_?secrets?|import_?staging_?secrets?)$/i;

const RUNTIME_ENV_SECRET_NAMES = [
  'GEMINI_API_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_URL',
  'SESSION_SECRET',
  'RECURSIVE_EARTH_OWNER_PASSCODE',
  'RECURSIVE_EARTH_IP_VAULT_SECRET',
  'RECURSIVE_EARTH_SIGNING_SECRET',
  'RECURSIVE_EARTH_IMPORT_STAGING_SECRET',
] as const;

function stripForbiddenExportKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenExportKeys(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_EXPORT_KEY_REGEX.test(k)) {
        continue;
      }
      out[k] = stripForbiddenExportKeys(v);
    }
    return out;
  }
  return value;
}

export function sanitizeStateForEncryptedExport<T>(state: T): { sanitized: T; rawJson: string } {
  const struct = hasValidBackupStructure(state);
  if (!struct.ok) {
    throw new Error(`State validation failed before export: ${struct.errors.join(' | ')}`);
  }
  const cloned = stripForbiddenExportKeys(JSON.parse(JSON.stringify(state))) as T;
  const rawJson = JSON.stringify(cloned, null, 2);

  for (const envName of RUNTIME_ENV_SECRET_NAMES) {
    const val = process.env[envName]?.trim();
    if (val && val.length >= 8 && rawJson.includes(val)) {
      throw new Error(
        `Export aborted: detected runtime credential (${envName}) inside backup payload.`
      );
    }
  }

  return { sanitized: cloned, rawJson };
}

function buildEncryptedBundleAad(params: {
  format: string;
  schema_version: string;
  backup_id: string;
  created_at: string;
  plaintext_sha256: string;
  compressed_sha256: string;
  counts: BackupRecordCounts;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      format: params.format,
      schema_version: params.schema_version,
      backup_id: params.backup_id,
      created_at: params.created_at,
      plaintext_sha256: params.plaintext_sha256,
      compressed_sha256: params.compressed_sha256,
      counts: params.counts,
    }),
    'utf-8'
  );
}

function deriveScryptKey(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; key_len: number }
): Buffer {
  return crypto.scryptSync(passphrase, salt, params.key_len, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_MAXMEM,
  });
}


type NativeImportStageDirectoryIdentity = {
  dev64: string;
  ino64: string;
  mode: number;
  uid: number;
  gid: number;
};

type NativeEncryptedImportStageMetadataV1 = {
  format_version: 1;
  stage_id: string;
  stage_name: string;
  backup_id: string;
  created_at: string;
  verified_at: string;
  schema_version: string;
  encrypted_bytes: number;
  payload_file: 'decrypted-state.json';
  payload_bytes: number;
  payload_sha256: string;
  expires_at: string;
  counts: BackupRecordCounts;
  root_identity: NativeImportStageDirectoryIdentity;
  stage_identity: NativeImportStageDirectoryIdentity;
  mac_sha256: string;
};

export type RecoveredNativeEncryptedImportStage<T> = {
  stageId: string;
  stageName: string;
  stageEntry: NativeReceiptEntryMetadata;
  backupId: string;
  createdAt: string;
  schemaVersion: string;
  encryptedBytes: number;
  payloadSha256: string;
  expiresAtMs: number;
  verification: BackupVerificationReport;
  state: T;
};

function nativeImportStageMacKey(): Buffer {
  const secret = process.env.RECURSIVE_EARTH_IMPORT_STAGING_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('RECURSIVE_EARTH_IMPORT_STAGING_SECRET must contain at least 32 UTF-8 bytes for authenticated native import staging.');
  }
  return crypto.createHmac('sha256', secret)
    .update('recursive-earth/native-encrypted-import-stage/v1', 'utf8')
    .digest();
}

function nativeImportStageIdentity(directory: NativeReceiptDirectoryCapability): NativeImportStageDirectoryIdentity {
  const identity = directory.getDirectoryIdentity?.();
  if (!identity || identity.identityAbiVersion !== 5 || identity.identityValid !== true ||
      typeof identity.dev64 !== 'bigint' || typeof identity.ino64 !== 'bigint') {
    throw new Error('native_import_stage_directory_identity_v5_required');
  }
  return {
    dev64: identity.dev64.toString(),
    ino64: identity.ino64.toString(),
    mode: identity.mode,
    uid: identity.uid,
    gid: identity.gid,
  };
}

function assertNativeImportStageIdentity(
  directory: NativeReceiptDirectoryCapability,
  expected: NativeImportStageDirectoryIdentity,
): void {
  const actual = nativeImportStageIdentity(directory);
  if (actual.dev64 !== expected.dev64 || actual.ino64 !== expected.ino64 ||
      actual.mode !== expected.mode || actual.uid !== expected.uid || actual.gid !== expected.gid) {
    throw new Error('native_import_stage_directory_identity_changed');
  }
}

function readNativeImportStageFile(
  directory: NativeReceiptDirectoryCapability,
  name: string,
  maxBytes: number,
): { bytes: Buffer; entry: NativeReceiptEntryMetadata } {
  const entry = directory.listEntries().find(item => item.name === name);
  if (!entry || entry.type !== 'file' || entry.size < 0 || entry.size > maxBytes) {
    throw new Error('native_import_stage_file_missing_or_invalid');
  }
  const file = directory.openReadArchive(name, entry);
  try {
    directory.assertEntryIdentity(name, file);
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maxBytes) {
      const chunk = file.read(Math.min(1024 * 1024, maxBytes + 1 - total));
      if (chunk.byteLength === 0) break;
      total += chunk.byteLength;
      if (total > maxBytes) throw new Error('native_import_stage_file_size_limit');
      chunks.push(chunk);
    }
    file.assertUnchanged();
    directory.assertEntryIdentity(name, file);
    const bytes = Buffer.concat(chunks, total);
    if (bytes.byteLength !== entry.size) throw new Error('native_import_stage_file_size_changed');
    return { bytes, entry };
  } finally {
    file.close();
  }
}

function publishNativeImportStageFile(
  directory: NativeReceiptDirectoryCapability,
  name: string,
  bytes: Buffer,
): void {
  const temporaryName = `.re-import-stage-tmp-${crypto.randomUUID()}`;
  const file = directory.createExclusive(temporaryName, 0o600);
  let closed = false;
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = file.write(bytes.subarray(offset));
      if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.byteLength - offset) {
        throw new Error('native_import_stage_short_write');
      }
      offset += written;
    }
    file.sync();
    file.close();
    closed = true;
    directory.sync();
    directory.publish(temporaryName, name, true);
    directory.sync();
    const readback = readNativeImportStageFile(directory, name, bytes.byteLength);
    if (!readback.bytes.equals(bytes)) throw new Error('native_import_stage_publication_readback_mismatch');
  } finally {
    if (!closed) file.close();
    // A temporary file is intentionally preserved after uncertain publication.
  }
}

function signNativeImportStageMetadata(
  metadata: Omit<NativeEncryptedImportStageMetadataV1, 'mac_sha256'>,
): NativeEncryptedImportStageMetadataV1 {
  const key = nativeImportStageMacKey();
  try {
    const mac = crypto.createHmac('sha256', key).update(JSON.stringify(metadata), 'utf8').digest('hex');
    return { ...metadata, mac_sha256: mac };
  } finally {
    key.fill(0);
  }
}

function verifyNativeImportStageMetadata(
  metadata: NativeEncryptedImportStageMetadataV1,
): boolean {
  const { mac_sha256, ...body } = metadata;
  if (!/^[a-f0-9]{64}$/.test(mac_sha256)) return false;
  const key = nativeImportStageMacKey();
  try {
    const expected = crypto.createHmac('sha256', key).update(JSON.stringify(body), 'utf8').digest();
    const actual = Buffer.from(mac_sha256, 'hex');
    return actual.byteLength === expected.byteLength && crypto.timingSafeEqual(actual, expected);
  } finally {
    key.fill(0);
  }
}

function createNativeEncryptedImportStage(params: {
  root: NativeReceiptDirectoryCapability;
  payload: Buffer;
  backupId: string;
  createdAt: string;
  verifiedAt: string;
  schemaVersion: string;
  encryptedBytes: number;
  counts: BackupRecordCounts;
  expiresAt: string;
}): { stageId: string; stageName: string; stageEntry: NativeReceiptEntryMetadata; payloadSha256: string } {
  params.root.assertPrivate();
  const rootIdentity = nativeImportStageIdentity(params.root);
  const stageId = `stg_${crypto.randomUUID()}`;
  const stageName = `re-import-stage-${stageId.slice(4)}`;
  params.root.mkdir(stageName, 0o700);
  params.root.sync();
  const stageDirectory = params.root.openChild(stageName);
  try {
    stageDirectory.assertPrivate();
    const stageIdentity = nativeImportStageIdentity(stageDirectory);
    const payloadSha256 = sha256Hex(params.payload);
    publishNativeImportStageFile(stageDirectory, 'decrypted-state.json', params.payload);
    const metadataBody: Omit<NativeEncryptedImportStageMetadataV1, 'mac_sha256'> = {
      format_version: 1,
      stage_id: stageId,
      stage_name: stageName,
      backup_id: params.backupId,
      created_at: params.createdAt,
      verified_at: params.verifiedAt,
      schema_version: params.schemaVersion,
      encrypted_bytes: params.encryptedBytes,
      payload_file: 'decrypted-state.json',
      payload_bytes: params.payload.byteLength,
      payload_sha256: payloadSha256,
      expires_at: params.expiresAt,
      counts: params.counts,
      root_identity: rootIdentity,
      stage_identity: stageIdentity,
    };
    publishNativeImportStageFile(
      stageDirectory,
      '.staging-meta.json',
      Buffer.from(JSON.stringify(signNativeImportStageMetadata(metadataBody)), 'utf8'),
    );
    const rootEntry = params.root.listEntries().find(item => item.name === stageName);
    if (!rootEntry || rootEntry.type !== 'directory') throw new Error('native_import_stage_root_entry_missing_after_publish');
    return { stageId, stageName, stageEntry: rootEntry, payloadSha256 };
  } finally {
    stageDirectory.close();
  }
}

/**
 * Revalidate native staging after process restart. The HMAC binds the stage
 * identity, parent identity, payload digest, bundle identity and expiry; reads
 * stay pinned to opened descriptors. Invalid or uncertain entries are reported
 * but never deleted here.
 */
export function recoverNativeEncryptedImportStages<T>(params: {
  root: NativeReceiptDirectoryCapability;
  validateState: (value: unknown) => value is T;
}): { recovered: RecoveredNativeEncryptedImportStage<T>[]; errors: string[] } {
  params.root.assertPrivate();
  const rootIdentity = nativeImportStageIdentity(params.root);
  const recovered: RecoveredNativeEncryptedImportStage<T>[] = [];
  const errors: string[] = [];
  for (const entry of params.root.listEntries()) {
    if (!entry.name.startsWith('re-import-stage-')) continue;
    if (entry.type !== 'directory') {
      errors.push(`Refusing unexpected import staging entry type: ${entry.name}`);
      continue;
    }
    let stageDirectory: NativeReceiptDirectoryCapability | undefined;
    try {
      stageDirectory = params.root.openChildArchive(entry.name, entry);
      stageDirectory.assertPrivate();
      const metadataBytes = readNativeImportStageFile(stageDirectory, '.staging-meta.json', 64 * 1024).bytes;
      const parsed: unknown = JSON.parse(metadataBytes.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('native_import_stage_metadata_invalid');
      const metadata = parsed as NativeEncryptedImportStageMetadataV1;
      if (metadata.format_version !== 1 || metadata.stage_name !== entry.name ||
          !/^stg_[0-9a-f-]{36}$/.test(metadata.stage_id) ||
          entry.name !== `re-import-stage-${metadata.stage_id.slice(4)}` ||
          metadata.payload_file !== 'decrypted-state.json' ||
          !Number.isSafeInteger(metadata.payload_bytes) || metadata.payload_bytes < 1 ||
          metadata.payload_bytes > MAX_IMPORT_PLAINTEXT_BYTES ||
          !Number.isSafeInteger(metadata.encrypted_bytes) || metadata.encrypted_bytes < 1 ||
          metadata.encrypted_bytes > MAX_IMPORT_CIPHERTEXT_BYTES ||
          !/^[a-f0-9]{64}$/.test(metadata.payload_sha256) ||
          !Number.isFinite(Date.parse(metadata.expires_at)) ||
          !verifyNativeImportStageMetadata(metadata)) {
        throw new Error('native_import_stage_metadata_authentication_failed');
      }
      assertNativeImportStageIdentity(params.root, metadata.root_identity);
      if (JSON.stringify(rootIdentity) !== JSON.stringify(metadata.root_identity)) {
        throw new Error('native_import_stage_root_identity_changed');
      }
      assertNativeImportStageIdentity(stageDirectory, metadata.stage_identity);
      const payload = readNativeImportStageFile(stageDirectory, metadata.payload_file, MAX_IMPORT_PLAINTEXT_BYTES).bytes;
      if (payload.byteLength !== metadata.payload_bytes || sha256Hex(payload) !== metadata.payload_sha256) {
        throw new Error('native_import_stage_payload_integrity_failed');
      }
      const state: unknown = JSON.parse(payload.toString('utf8'));
      const structure = hasValidBackupStructure(state);
      if (!structure.ok || !structure.counts || !params.validateState(state)) {
        throw new Error('native_import_stage_state_revalidation_failed');
      }
      const counts = metadata.counts;
      const actual = structure.counts;
      if (counts.users !== actual.users || counts.sectors !== actual.sectors ||
          counts.descendants !== actual.descendants || counts.version_history_total !== actual.version_history_total ||
          counts.ucre_records !== actual.ucre_records || counts.recoin_wallets !== actual.recoin_wallets ||
          counts.recoin_ledger !== actual.recoin_ledger || counts.ecosystem_checkpoints !== actual.ecosystem_checkpoints ||
          counts.audit_logs !== actual.audit_logs) {
        throw new Error('native_import_stage_count_revalidation_failed');
      }
      const verifiedAt = metadata.verified_at;
      const verification: BackupVerificationReport = {
        backup_id: metadata.backup_id,
        verified_at: verifiedAt,
        valid_and_recoverable: true,
        manifest_ok: true,
        archive_exists: true,
        archive_checksum_ok: true,
        decompress_ok: true,
        state_checksum_ok: true,
        json_parse_ok: true,
        tmpdir_roundtrip_ok: true,
        structure_invariants_ok: true,
        counts_match_manifest: true,
        reconstructed_counts: actual,
        checks: [
          { name: 'native_stage_metadata_hmac', passed: true, detail: 'Authenticated staging metadata verified after process restart.' },
          { name: 'native_stage_directory_identity', passed: true, detail: 'Parent and stage directory identities match authenticated metadata.' },
          { name: 'native_stage_payload_sha256', passed: true, detail: 'Pinned staged payload read and SHA-256 verification passed.' },
          { name: 'native_stage_state_revalidation', passed: true, detail: 'Recovered staged state passes structure, domain and count validation.' },
        ],
        errors: [],
      };
      recovered.push({
        stageId: metadata.stage_id,
        stageName: entry.name,
        stageEntry: entry,
        backupId: metadata.backup_id,
        createdAt: metadata.created_at,
        schemaVersion: metadata.schema_version,
        encryptedBytes: metadata.encrypted_bytes,
        payloadSha256: metadata.payload_sha256,
        expiresAtMs: Date.parse(metadata.expires_at),
        verification,
        state: state as T,
      });
    } catch (error) {
      errors.push(`Unable to revalidate staged import ${entry.name}: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      try { stageDirectory?.close(); } catch (error) {
        errors.push(`Unable to close staged import descriptor ${entry.name}: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }
  }
  return { recovered, errors };
}

export function readNativeEncryptedImportStagePayload(params: {
  root: NativeReceiptDirectoryCapability;
  stageName: string;
  expectedEntry: NativeReceiptEntryMetadata;
  expectedSha256: string;
}): Buffer {
  params.root.assertPrivate();
  if (params.expectedEntry.name !== params.stageName || params.expectedEntry.type !== 'directory') {
    throw new Error('native_import_stage_expected_directory_identity_invalid');
  }
  const stageDirectory = params.root.openChildArchive(params.stageName, params.expectedEntry);
  try {
    const metadataBytes = readNativeImportStageFile(stageDirectory, '.staging-meta.json', 64 * 1024).bytes;
    const metadata = JSON.parse(metadataBytes.toString('utf8')) as NativeEncryptedImportStageMetadataV1;
    if (!verifyNativeImportStageMetadata(metadata) ||
        metadata.format_version !== 1 ||
        metadata.stage_name !== params.stageName ||
        !/^stg_[0-9a-f-]{36}$/.test(metadata.stage_id) ||
        params.stageName !== `re-import-stage-${metadata.stage_id.slice(4)}` ||
        metadata.payload_file !== 'decrypted-state.json' ||
        !Number.isSafeInteger(metadata.payload_bytes) || metadata.payload_bytes < 1 ||
        metadata.payload_bytes > MAX_IMPORT_PLAINTEXT_BYTES ||
        metadata.payload_sha256 !== params.expectedSha256) {
      throw new Error('native_import_stage_metadata_authentication_failed');
    }
    assertNativeImportStageIdentity(params.root, metadata.root_identity);
    assertNativeImportStageIdentity(stageDirectory, metadata.stage_identity);
    const payload = readNativeImportStageFile(stageDirectory, metadata.payload_file, MAX_IMPORT_PLAINTEXT_BYTES).bytes;
    if (payload.byteLength !== metadata.payload_bytes || sha256Hex(payload) !== params.expectedSha256) {
      throw new Error('native_import_stage_payload_integrity_failed');
    }
    return payload;
  } finally {
    stageDirectory.close();
  }
}

export function removeNativeEncryptedImportStage(
  root: NativeReceiptDirectoryCapability,
  stageName: string,
  expectedEntry: NativeReceiptEntryMetadata,
): void {
  if (expectedEntry.name !== stageName || expectedEntry.type !== 'directory') {
    throw new Error('native_import_stage_cleanup_expected_identity_invalid');
  }
  removePinnedDirectoryTree(root, stageName, expectedEntry);
}

export function createEncryptedBackupBundle<T>(params: {
  state: T;
  passphrase: string;
}): EncryptedBackupBundle {
  const passphrase = typeof params.passphrase === 'string' ? params.passphrase : '';
  if (passphrase.trim().length < MIN_RECOVERY_PASSPHRASE_LENGTH) {
    throw new Error(
      `Recovery secret must be at least ${MIN_RECOVERY_PASSPHRASE_LENGTH} non-whitespace characters.`
    );
  }

  const { sanitized, rawJson } = sanitizeStateForEncryptedExport(params.state);
  const rawBuf = Buffer.from(rawJson, 'utf-8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });

  const now = new Date().toISOString();
  const safeTs = now.replace(/[:.]/g, '-');
  const backupId = `ebk_${safeTs}_${crypto.randomBytes(4).toString('hex')}`;
  const counts = computeStateRecordCounts(sanitized);

  const plaintextSha256 = sha256Hex(rawBuf);
  const compressedSha256 = sha256Hex(gzBuf);
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const aad = buildEncryptedBundleAad({
    format: ENCRYPTED_BACKUP_FORMAT,
    schema_version: ENCRYPTED_BACKUP_SCHEMA_VERSION,
    backup_id: backupId,
    created_at: now,
    plaintext_sha256: plaintextSha256,
    compressed_sha256: compressedSha256,
    counts,
  });

  const key = deriveScryptKey(passphrase, salt, SCRYPT_PARAMS);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertextBuf = Buffer.concat([cipher.update(gzBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ciphertextSha256 = sha256Hex(ciphertextBuf);

    return {
      format: ENCRYPTED_BACKUP_FORMAT,
      schema_version: ENCRYPTED_BACKUP_SCHEMA_VERSION,
      backup_id: backupId,
      created_at: now,
      raw_bytes: rawBuf.length,
      compressed_bytes: gzBuf.length,
      encrypted_bytes: ciphertextBuf.length,
      counts,
      crypto: {
        kdf: 'scrypt',
        kdf_params: { ...SCRYPT_PARAMS },
        salt_hex: salt.toString('hex'),
        cipher: 'aes-256-gcm',
        iv_hex: iv.toString('hex'),
        auth_tag_hex: authTag.toString('hex'),
        aad_bound: true,
      },
      integrity: {
        plaintext_sha256: plaintextSha256,
        compressed_sha256: compressedSha256,
        ciphertext_sha256: ciphertextSha256,
      },
      ciphertext_base64: ciphertextBuf.toString('base64'),
    };
  } finally {
    key.fill(0);
  }
}

export function decryptAndVerifyEncryptedBackupInIsolation<T>(params: {
  bundleInput: unknown;
  passphrase: string;
  stagingRootDir?: string;
  stagingDirectoryCapability?: NativeReceiptDirectoryCapability;
  stageId?: string;
  stageExpiresAt?: string;
  validateState: (obj: unknown) => obj is T;
}): {
  ok: boolean;
  bundle?: EncryptedBackupBundle;
  state?: T;
  stagedFilePath?: string;
  stagedDir?: string;
  stageId?: string;
  stageName?: string;
  stageEntry?: NativeReceiptEntryMetadata;
  payloadSha256?: string;
  verification: BackupVerificationReport;
  error?: string;
} {
  const verifiedAt = new Date().toISOString();
  const checks: BackupVerificationCheck[] = [];
  const errors: string[] = [];

  const failReport = (backupId = 'unknown'): BackupVerificationReport => ({
    backup_id: backupId,
    verified_at: verifiedAt,
    valid_and_recoverable: false,
    manifest_ok: false,
    archive_exists: false,
    archive_checksum_ok: false,
    decompress_ok: false,
    state_checksum_ok: false,
    json_parse_ok: false,
    tmpdir_roundtrip_ok: false,
    structure_invariants_ok: false,
    counts_match_manifest: false,
    reconstructed_counts: null,
    checks,
    errors,
  });

  let parsedBundle: EncryptedBackupBundle;
  try {
    if (
      typeof params.bundleInput === 'string' &&
      Buffer.byteLength(params.bundleInput, 'utf-8') > MAX_IMPORT_RAW_INPUT_BYTES
    ) {
      throw new Error(
        `Encrypted backup input exceeds maximum allowed envelope size (${MAX_IMPORT_RAW_INPUT_BYTES} bytes).`
      );
    }
    const rawObj =
      typeof params.bundleInput === 'string'
        ? (JSON.parse(params.bundleInput) as unknown)
        : params.bundleInput;
    if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
      throw new Error('Encrypted backup bundle must be a JSON object.');
    }
    const b = rawObj as Partial<EncryptedBackupBundle>;
    if (b.format !== ENCRYPTED_BACKUP_FORMAT || b.schema_version !== ENCRYPTED_BACKUP_SCHEMA_VERSION) {
      throw new Error('Unsupported encrypted backup format or schema version.');
    }
    if (
      !b.backup_id ||
      !b.created_at ||
      !b.counts ||
      !b.crypto ||
      b.crypto.kdf !== 'scrypt' ||
      b.crypto.cipher !== 'aes-256-gcm' ||
      !b.crypto.salt_hex ||
      !b.crypto.iv_hex ||
      !b.crypto.auth_tag_hex ||
      !b.crypto.kdf_params ||
      !b.integrity?.plaintext_sha256 ||
      !b.integrity?.compressed_sha256 ||
      !b.integrity?.ciphertext_sha256 ||
      typeof b.ciphertext_base64 !== 'string' ||
      !b.ciphertext_base64
    ) {
      throw new Error('Encrypted backup outer manifest is missing required cryptographic or integrity fields.');
    }
    const estimatedCipherBytes = Math.ceil((b.ciphertext_base64.length * 3) / 4);
    if (
      estimatedCipherBytes > MAX_IMPORT_CIPHERTEXT_BYTES ||
      (typeof b.encrypted_bytes === 'number' &&
        (b.encrypted_bytes <= 0 || b.encrypted_bytes > MAX_IMPORT_CIPHERTEXT_BYTES))
    ) {
      throw new Error(
        `Encrypted payload exceeds bounded import limit (${MAX_IMPORT_CIPHERTEXT_BYTES} bytes).`
      );
    }
    if (
      typeof b.raw_bytes === 'number' &&
      (b.raw_bytes <= 0 || b.raw_bytes > MAX_IMPORT_PLAINTEXT_BYTES)
    ) {
      throw new Error(
        `Declared plaintext backup size exceeds bounded import limit (${MAX_IMPORT_PLAINTEXT_BYTES} bytes).`
      );
    }
    const kdf = b.crypto.kdf_params;
    if (
      !Number.isSafeInteger(kdf.N) ||
      kdf.N < 16384 ||
      kdf.N > 131072 ||
      (kdf.N & (kdf.N - 1)) !== 0 ||
      !Number.isSafeInteger(kdf.r) ||
      kdf.r < 1 ||
      kdf.r > 16 ||
      !Number.isSafeInteger(kdf.p) ||
      kdf.p < 1 ||
      kdf.p > 8 ||
      !Number.isSafeInteger(kdf.key_len) ||
      kdf.key_len !== 32
    ) {
      throw new Error('Unsupported or unsafe scrypt parameters in backup manifest.');
    }
    if (
      !/^[0-9a-f]{64}$/i.test(b.crypto.salt_hex) ||
      !/^[0-9a-f]{24}$/i.test(b.crypto.iv_hex) ||
      !/^[0-9a-f]{32}$/i.test(b.crypto.auth_tag_hex)
    ) {
      throw new Error('Invalid encrypted backup salt, IV, or authentication-tag encoding/length.');
    }
    parsedBundle = b as EncryptedBackupBundle;
    checks.push({
      name: 'outer_manifest_read',
      passed: true,
      detail: `Parsed ${parsedBundle.format} v${parsedBundle.schema_version} (${parsedBundle.backup_id}).`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid encrypted backup envelope.';
    errors.push(msg);
    checks.push({ name: 'outer_manifest_read', passed: false, detail: msg });
    return { ok: false, verification: failReport(), error: msg };
  }

  const backupId = parsedBundle.backup_id;
  const passphrase = typeof params.passphrase === 'string' ? params.passphrase : '';
  if (!passphrase) {
    const msg = 'Recovery secret is required to decrypt this backup.';
    errors.push(msg);
    checks.push({ name: 'recovery_secret_provided', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }

  const ciphertextBuf = Buffer.from(parsedBundle.ciphertext_base64, 'base64');
  if (ciphertextBuf.length === 0 || ciphertextBuf.length > MAX_IMPORT_CIPHERTEXT_BYTES) {
    const msg = `Ciphertext size (${ciphertextBuf.length} bytes) violates bounded import limits.`;
    errors.push(msg);
    checks.push({ name: 'ciphertext_size_bound', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }
  const actualCipherSha = sha256Hex(ciphertextBuf);
  if (actualCipherSha !== parsedBundle.integrity.ciphertext_sha256) {
    const msg = 'Ciphertext SHA-256 mismatch: backup archive appears corrupted or modified.';
    errors.push(msg);
    checks.push({ name: 'ciphertext_sha256', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }
  checks.push({
    name: 'ciphertext_sha256',
    passed: true,
    detail: `Ciphertext SHA-256 verified (${actualCipherSha.slice(0, 12)}...).`,
  });

  let gzBuf: Buffer | null = null;
  const salt = Buffer.from(parsedBundle.crypto.salt_hex, 'hex');
  const iv = Buffer.from(parsedBundle.crypto.iv_hex, 'hex');
  const authTag = Buffer.from(parsedBundle.crypto.auth_tag_hex, 'hex');
  let key: Buffer;
  try {
    key = deriveScryptKey(passphrase, salt, parsedBundle.crypto.kdf_params);
    checks.push({
      name: 'scrypt_key_derivation',
      passed: true,
      detail: 'Recovery key derivation completed with validated scrypt parameters.',
    });
  } catch (err) {
    const msg = `Recovery key derivation failed: ${err instanceof Error ? err.message : 'invalid scrypt parameters'}`;
    errors.push(msg);
    checks.push({ name: 'scrypt_key_derivation', passed: false, detail: msg });
    return {
      ok: false,
      verification: {
        ...failReport(backupId),
        manifest_ok: true,
        archive_exists: true,
        archive_checksum_ok: true,
      },
      error: msg,
    };
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    if (parsedBundle.crypto.aad_bound) {
      decipher.setAAD(
        buildEncryptedBundleAad({
          format: parsedBundle.format,
          schema_version: parsedBundle.schema_version,
          backup_id: parsedBundle.backup_id,
          created_at: parsedBundle.created_at,
          plaintext_sha256: parsedBundle.integrity.plaintext_sha256,
          compressed_sha256: parsedBundle.integrity.compressed_sha256,
          counts: parsedBundle.counts,
        })
      );
    }
    decipher.setAuthTag(authTag);
    gzBuf = Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]);
    checks.push({
      name: 'aes_256_gcm_auth_decrypt',
      passed: true,
      detail: 'Authenticated AES-256-GCM decryption and AAD tag verification succeeded.',
    });
  } catch {
    const msg =
      'Decryption or GCM authentication failed: wrong recovery secret or tampered backup manifest/ciphertext.';
    errors.push(msg);
    checks.push({ name: 'aes_256_gcm_auth_decrypt', passed: false, detail: msg });
    return {
      ok: false,
      verification: {
        ...failReport(backupId),
        manifest_ok: true,
        archive_exists: true,
        archive_checksum_ok: true,
      },
      error: msg,
    };
  } finally {
    key.fill(0);
  }

  const actualGzSha = sha256Hex(gzBuf);
  if (actualGzSha !== parsedBundle.integrity.compressed_sha256) {
    const msg = 'Compressed payload SHA-256 mismatch after decryption.';
    errors.push(msg);
    checks.push({ name: 'compressed_sha256', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }
  checks.push({
    name: 'compressed_sha256',
    passed: true,
    detail: `Compressed gzip SHA-256 verified (${actualGzSha.slice(0, 12)}...).`,
  });

  const gzLength = gzBuf.length;
  let rawBuf: Buffer | null = null;
  try {
    rawBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: MAX_IMPORT_PLAINTEXT_BYTES });
    gzBuf = null;
    checks.push({
      name: 'gzip_decompress',
      passed: true,
      detail: `Decompressed ${gzLength} bytes to ${rawBuf.length} bytes within ${MAX_IMPORT_PLAINTEXT_BYTES}B ceiling.`,
    });
  } catch (err) {
    gzBuf = null;
    const msg = `Gzip decompression failed or exceeded ${MAX_IMPORT_PLAINTEXT_BYTES}B safety limit: ${err instanceof Error ? err.message : 'unknown error'}`;
    errors.push(msg);
    checks.push({ name: 'gzip_decompress', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }

  const actualPlainSha = sha256Hex(rawBuf);
  if (actualPlainSha !== parsedBundle.integrity.plaintext_sha256) {
    rawBuf = null;
    const msg = 'Plaintext JSON SHA-256 mismatch after decompression.';
    errors.push(msg);
    checks.push({ name: 'plaintext_sha256', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }
  checks.push({
    name: 'plaintext_sha256',
    passed: true,
    detail: `Plaintext state SHA-256 verified (${actualPlainSha.slice(0, 12)}...).`,
  });

  let parsedState: unknown;
  try {
    parsedState = JSON.parse(rawBuf.toString('utf-8'));
    checks.push({ name: 'json_parse', passed: true, detail: 'Decrypted JSON state parsed cleanly.' });
  } catch (err) {
    rawBuf = null;
    const msg = `JSON parse failed: ${err instanceof Error ? err.message : 'invalid JSON'}`;
    errors.push(msg);
    checks.push({ name: 'json_parse', passed: false, detail: msg });
    return { ok: false, verification: failReport(backupId), error: msg };
  }

  // Write verified raw buffer directly into isolated staging directory and verify via chunked SHA-256
  let stagedDir: string | null = null;
  let stagedFilePath: string | null = null;
  let stageId: string | undefined;
  let stageName: string | undefined;
  let stageEntry: NativeReceiptEntryMetadata | undefined;
  let stagedPayloadSha = actualPlainSha;
  let tmpdirRoundtripOk = false;
  try {
    if (params.stagingDirectoryCapability) {
      const nativeStage = createNativeEncryptedImportStage({
        root: params.stagingDirectoryCapability,
        payload: rawBuf,
        backupId,
        createdAt: parsedBundle.created_at,
        verifiedAt,
        schemaVersion: parsedBundle.schema_version,
        encryptedBytes: parsedBundle.encrypted_bytes,
        counts: parsedBundle.counts,
        expiresAt: params.stageExpiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      });
      stageId = nativeStage.stageId;
      stageName = nativeStage.stageName;
      stageEntry = nativeStage.stageEntry;
      stagedDir = path.join(params.stagingRootDir || 'native-import-staging', stageName);
      stagedFilePath = path.join(stagedDir, 'decrypted-state.json');
      stagedPayloadSha = nativeStage.payloadSha256;
      rawBuf = null;
    } else {
      const baseTmp = params.stagingRootDir || os.tmpdir();
      fs.mkdirSync(baseTmp, { recursive: true, mode: 0o700 });
      stagedDir = fs.mkdtempSync(path.join(baseTmp, 're-import-stage-'));
      stagedFilePath = path.join(stagedDir, 'decrypted-state.json');
      atomicWriteFile(stagedFilePath, rawBuf);
      rawBuf = null;
      atomicWriteFile(
        path.join(stagedDir, '.staging-meta.json'),
        JSON.stringify({ backup_id: backupId, created_at: verifiedAt, pid: process.pid }, null, 2)
      );
      stagedPayloadSha = hashFileSha256Sync(stagedFilePath);
      if (stagedPayloadSha !== actualPlainSha) {
        throw new Error('Isolated staging write/read SHA-256 mismatch.');
      }
    }
    if (stagedPayloadSha !== actualPlainSha) throw new Error('Isolated staging write/read SHA-256 mismatch.');
    tmpdirRoundtripOk = true;
    checks.push({
      name: params.stagingDirectoryCapability ? 'descriptor_relative_authenticated_staging' : 'isolated_tmpdir_staging',
      passed: true,
      detail: params.stagingDirectoryCapability
        ? 'Staged decrypted state through retained directory/file descriptors; authenticated metadata and pinned SHA-256 read-back passed.'
        : 'Staged decrypted state atomically inside isolated staging directory and verified chunked SHA-256.',
    });
  } catch (err) {
    rawBuf = null;
    const msg = `Isolated staging failed: ${err instanceof Error ? err.message : 'unknown error'}`;
    errors.push(msg);
    checks.push({ name: 'isolated_tmpdir_staging', passed: false, detail: msg });
    if (stagedDir && !params.stagingDirectoryCapability) {
      try { fs.rmSync(stagedDir, { recursive: true, force: true }); } catch { /* preserve ambiguous native stage evidence */ }
    }
    return { ok: false, verification: failReport(backupId), error: msg };
  }

  const struct = hasValidBackupStructure(parsedState);
  const domainValid = params.validateState(parsedState);
  const structureOk = struct.ok && domainValid;
  if (structureOk) {
    checks.push({
      name: 'structure_invariants',
      passed: true,
      detail: 'Owner identity, sectors, descendants (version_history & lineage_path), UCRE, and wallets validated.',
    });
  } else {
    const detail = struct.errors.join(' | ') || 'State domain validation failed.';
    errors.push(detail);
    checks.push({ name: 'structure_invariants', passed: false, detail });
  }

  const reconstructedCounts = struct.counts;
  let countsMatchManifest = false;
  if (reconstructedCounts) {
    const m = parsedBundle.counts;
    const r = reconstructedCounts;
    countsMatchManifest =
      m.users === r.users &&
      m.sectors === r.sectors &&
      m.descendants === r.descendants &&
      m.version_history_total === r.version_history_total &&
      m.ucre_records === r.ucre_records &&
      m.recoin_wallets === r.recoin_wallets &&
      m.recoin_ledger === r.recoin_ledger &&
      m.ecosystem_checkpoints === r.ecosystem_checkpoints &&
      m.audit_logs === r.audit_logs;
    if (countsMatchManifest) {
      checks.push({
        name: 'counts_match_manifest',
        passed: true,
        detail: `Manifest counts match decrypted payload (${r.users} users, ${r.descendants} descendants, ${r.version_history_total} versions).`,
      });
    } else {
      const msg = 'Decrypted payload record counts do not match outer manifest counts.';
      errors.push(msg);
      checks.push({ name: 'counts_match_manifest', passed: false, detail: msg });
    }
  }

  const validAndRecoverable =
    tmpdirRoundtripOk && structureOk && countsMatchManifest && errors.length === 0;

  if (!validAndRecoverable && stagedDir) {
    try {
      if (params.stagingDirectoryCapability && stageName && stageEntry) {
        removeNativeEncryptedImportStage(params.stagingDirectoryCapability, stageName, stageEntry);
      } else if (!params.stagingDirectoryCapability) {
        fs.rmSync(stagedDir, { recursive: true, force: true });
      }
    } catch {
      // Preserve ambiguous cleanup evidence; the caller's staged directory remains discoverable.
    }
    stagedDir = null;
    stagedFilePath = null;
    stageId = undefined;
    stageName = undefined;
    stageEntry = undefined;
  }

  const report: BackupVerificationReport = {
    backup_id: backupId,
    verified_at: verifiedAt,
    valid_and_recoverable: validAndRecoverable,
    manifest_ok: true,
    archive_exists: true,
    archive_checksum_ok: true,
    decompress_ok: true,
    state_checksum_ok: true,
    json_parse_ok: true,
    tmpdir_roundtrip_ok: tmpdirRoundtripOk,
    structure_invariants_ok: structureOk,
    counts_match_manifest: countsMatchManifest,
    reconstructed_counts: reconstructedCounts,
    checks,
    errors,
  };

  if (!validAndRecoverable || !stagedFilePath || !stagedDir) {
    return {
      ok: false,
      verification: report,
      error: errors.join(' | ') || 'Encrypted backup failed validation.',
    };
  }

  return {
    ok: true,
    bundle: parsedBundle,
    state: parsedState as T,
    stagedFilePath,
    stagedDir,
    stageId,
    stageName,
    stageEntry,
    payloadSha256: stagedPayloadSha,
    verification: report,
  };
}

export function buildBackupImportDiff(liveState: unknown, candidateState: unknown): BackupImportDiff {
  const liveCounts = computeStateRecordCounts(liveState);
  const backupCounts = computeStateRecordCounts(candidateState);
  const rows = [
    { label: 'Users', live_count: liveCounts.users, backup_count: backupCounts.users, delta: backupCounts.users - liveCounts.users },
    { label: 'Sectors', live_count: liveCounts.sectors, backup_count: backupCounts.sectors, delta: backupCounts.sectors - liveCounts.sectors },
    { label: 'Descendants', live_count: liveCounts.descendants, backup_count: backupCounts.descendants, delta: backupCounts.descendants - liveCounts.descendants },
    { label: 'Version History Entries', live_count: liveCounts.version_history_total, backup_count: backupCounts.version_history_total, delta: backupCounts.version_history_total - liveCounts.version_history_total },
    { label: 'UCRE DNA Records', live_count: liveCounts.ucre_records, backup_count: backupCounts.ucre_records, delta: backupCounts.ucre_records - liveCounts.ucre_records },
    { label: 'RECOIN Wallets', live_count: liveCounts.recoin_wallets, backup_count: backupCounts.recoin_wallets, delta: backupCounts.recoin_wallets - liveCounts.recoin_wallets },
    { label: 'RECOIN Ledger Entries', live_count: liveCounts.recoin_ledger, backup_count: backupCounts.recoin_ledger, delta: backupCounts.recoin_ledger - liveCounts.recoin_ledger },
    { label: 'Checkpoints', live_count: liveCounts.ecosystem_checkpoints, backup_count: backupCounts.ecosystem_checkpoints, delta: backupCounts.ecosystem_checkpoints - liveCounts.ecosystem_checkpoints },
    { label: 'Audit Logs', live_count: liveCounts.audit_logs, backup_count: backupCounts.audit_logs, delta: backupCounts.audit_logs - liveCounts.audit_logs },
  ];

  const liveObj = (liveState && typeof liveState === 'object' ? liveState : {}) as Record<string, unknown>;
  const candObj = (candidateState && typeof candidateState === 'object' ? candidateState : {}) as Record<string, unknown>;

  const liveDescList = Array.isArray(liveObj.descendants) ? (liveObj.descendants as Array<Record<string, unknown>>) : [];
  const candDescList = Array.isArray(candObj.descendants) ? (candObj.descendants as Array<Record<string, unknown>>) : [];

  const liveMap = new Map(liveDescList.map((d) => [String(d.id), d]));
  const candMap = new Map(candDescList.map((d) => [String(d.id), d]));

  const descendantsInBackupOnly: string[] = [];
  const descendantsInLiveOnly: string[] = [];
  const descendantsModified: string[] = [];

  for (const [id, cd] of candMap.entries()) {
    const ld = liveMap.get(id);
    if (!ld) {
      descendantsInBackupOnly.push(`${String(cd.name || id)} (${id})`);
    } else if (
      ld.version !== cd.version ||
      ld.updated_at !== cd.updated_at ||
      (Array.isArray(ld.version_history) ? ld.version_history.length : 0) !==
        (Array.isArray(cd.version_history) ? cd.version_history.length : 0)
    ) {
      descendantsModified.push(`${String(cd.name || id)} (${String(ld.version)} -> ${String(cd.version)})`);
    }
  }
  for (const [id, ld] of liveMap.entries()) {
    if (!candMap.has(id)) {
      descendantsInLiveOnly.push(`${String(ld.name || id)} (${id})`);
    }
  }

  const liveOwnerEmail = String(liveObj.owner_email || '');
  const backupOwnerEmail = String(candObj.owner_email || '');
  const ownerEmailMatch =
    Boolean(liveOwnerEmail) &&
    Boolean(backupOwnerEmail) &&
    liveOwnerEmail.toLowerCase() === backupOwnerEmail.toLowerCase();

  const warnings: string[] = [];
  if (descendantsInLiveOnly.length > 0) {
    warnings.push(
      `Restoring this backup replaces live state and omits ${descendantsInLiveOnly.length} descendant(s) currently present in live state (a pre-restore local backup will be created automatically before replacement).`
    );
  }
  if (!ownerEmailMatch) {
    warnings.push(
      `Owner email differs between live state (${liveOwnerEmail || 'unset'}) and backup (${backupOwnerEmail || 'unset'}).`
    );
  }
  if (backupCounts.audit_logs < liveCounts.audit_logs) {
    warnings.push(
      `Backup contains fewer audit entries (${backupCounts.audit_logs}) than live state (${liveCounts.audit_logs}).`
    );
  }

  return {
    rows,
    descendants_in_backup_only: descendantsInBackupOnly,
    descendants_in_live_only: descendantsInLiveOnly,
    descendants_modified: descendantsModified,
    backup_owner_email: backupOwnerEmail,
    live_owner_email: liveOwnerEmail,
    owner_email_match: ownerEmailMatch,
    warnings,
  };
}

// -----------------------------------------------------------------------------
// WS-2: Non-Destructive Audit Log Archival & Displaced Checkpoint Archival
// -----------------------------------------------------------------------------
export const AUDIT_ARCHIVE_FORMAT = 'recursive-earth-audit-archive-v1' as const;

interface AuditArchiveChunkMeta {
  chunk_id: string;
  filename: string;
  created_at: string;
  entry_count: number;
  sha256: string;
  oldest_created_at: string;
  newest_created_at: string;
}

interface AuditArchiveIndex {
  format: typeof AUDIT_ARCHIVE_FORMAT;
  updated_at: string;
  total_archived_entries: number;
  chunks: AuditArchiveChunkMeta[];
}

interface AuditArchiveChunkPayload {
  chunk_id: string;
  created_at: string;
  entry_count: number;
  entries: AuditLogEntry[];
}

function isArchiveRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isArchiveTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && Number.isFinite(Date.parse(value));
}
function validateAuditArchiveEntry(value: unknown, index: number): AuditLogEntry {
  if (!isArchiveRecord(value) || typeof value.id !== 'string' || value.id.length === 0 || value.id.length > 256 ||
      !(value.actor_id === null || typeof value.actor_id === 'string') || typeof value.actor_email !== 'string' ||
      typeof value.event_type !== 'string' || !(['info', 'warning', 'critical'] as unknown[]).includes(value.severity) ||
      typeof value.resource_type !== 'string' || !(value.resource_id === null || typeof value.resource_id === 'string') ||
      !(['allowed', 'denied', 'recorded'] as unknown[]).includes(value.outcome) ||
      typeof value.details !== 'string' || !isArchiveTimestamp(value.created_at)) {
    throw new Error(`Audit archive entry ${index} failed structural validation.`);
  }
  return value as unknown as AuditLogEntry;
}
function validateAuditArchiveEntries(value: unknown): AuditLogEntry[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100000) {
    throw new Error('Audit archive entries array has an invalid bounded length.');
  }
  const entries = value.map((entry, index) => validateAuditArchiveEntry(entry, index));
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error('Audit archive chunk contains duplicate entry identifiers.');
    ids.add(entry.id);
  }
  return entries;
}
function parseAuditArchiveIndexValue(value: unknown): AuditArchiveIndex {
  if (!isArchiveRecord(value) || value.format !== AUDIT_ARCHIVE_FORMAT || !isArchiveTimestamp(value.updated_at) ||
      !Number.isSafeInteger(value.total_archived_entries) || (value.total_archived_entries as number) < 0 ||
      !Array.isArray(value.chunks) || value.chunks.length > 10000) {
    throw new Error('Audit archive index failed structural validation.');
  }
  const ids = new Set<string>(); const filenames = new Set<string>(); let total = 0;
  const chunks: AuditArchiveChunkMeta[] = [];
  for (const [index, candidate] of value.chunks.entries()) {
    if (!isArchiveRecord(candidate)) throw new Error(`Audit archive chunk metadata ${index} is not an object.`);
    const meta = candidate;
    if (typeof meta.chunk_id !== 'string' || !/^audit_chunk_[A-Za-z0-9_-]{1,112}$/.test(meta.chunk_id) ||
        typeof meta.filename !== 'string' || meta.filename !== `${meta.chunk_id}.json` ||
        path.basename(meta.filename) !== meta.filename || !isArchiveTimestamp(meta.created_at) ||
        !Number.isSafeInteger(meta.entry_count) || (meta.entry_count as number) <= 0 ||
        (meta.entry_count as number) > 100000 || typeof meta.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(meta.sha256) || !isArchiveTimestamp(meta.oldest_created_at) ||
        !isArchiveTimestamp(meta.newest_created_at) ||
        Date.parse(meta.oldest_created_at) > Date.parse(meta.newest_created_at)) {
      throw new Error(`Audit archive chunk metadata ${index} failed structural validation.`);
    }
    if (ids.has(meta.chunk_id) || filenames.has(meta.filename)) {
      throw new Error('Audit archive index contains duplicate chunk identifiers or filenames.');
    }
    ids.add(meta.chunk_id); filenames.add(meta.filename); total += meta.entry_count as number;
    if (!Number.isSafeInteger(total)) throw new Error('Audit archive aggregate entry count exceeds the safe integer range.');
    chunks.push(meta as unknown as AuditArchiveChunkMeta);
  }
  if (total !== value.total_archived_entries) throw new Error('Audit archive aggregate entry count does not match its chunk metadata.');
  return { format: AUDIT_ARCHIVE_FORMAT, updated_at: value.updated_at, total_archived_entries: value.total_archived_entries as number, chunks };
}
function parseAuditArchiveChunkBytes(raw: Buffer, meta: AuditArchiveChunkMeta): AuditLogEntry[] {
  const value = JSON.parse(raw.toString('utf8')) as unknown;
  if (!isArchiveRecord(value) || value.chunk_id !== meta.chunk_id || value.created_at !== meta.created_at ||
      !Number.isSafeInteger(value.entry_count) || value.entry_count !== meta.entry_count) {
    throw new Error(`Audit archive chunk ${meta.filename} metadata does not match its index entry.`);
  }
  const entries = validateAuditArchiveEntries(value.entries);
  if (entries.length !== meta.entry_count) throw new Error(`Audit archive chunk ${meta.filename} entry count does not match its payload.`);
  let oldest = Number.POSITIVE_INFINITY; let newest = Number.NEGATIVE_INFINITY;
  for (const entry of entries) { const ts = Date.parse(entry.created_at); oldest = Math.min(oldest, ts); newest = Math.max(newest, ts); }
  if (oldest !== Date.parse(meta.oldest_created_at) || newest !== Date.parse(meta.newest_created_at)) {
    throw new Error(`Audit archive chunk ${meta.filename} timestamp bounds do not match its entries.`);
  }
  return entries;
}

function readAuditArchiveIndex(indexPath: string, nativeDirectory?: NativeReceiptDirectoryCapability): AuditArchiveIndex | null {
  const raw = nativeDirectory
    ? (nativeDirectory.list().includes('audit-index.json') ? readNativeBackupFile(nativeDirectory, 'audit-index.json', 4 * 1024 * 1024) : null)
    : (fs.existsSync(indexPath) ? readRegularFileNoFollow(indexPath, 4 * 1024 * 1024) : null);
  if (raw === null) return null;
  return parseAuditArchiveIndexValue(JSON.parse(raw.toString('utf-8')) as unknown);
}

export function archiveOverflowAuditEntries(
  auditArchiveDir: string,
  overflowEntries: AuditLogEntry[],
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
  onPhase?: (phase: 'after_chunk_published_before_index') => void,
): {
  ok: boolean;
  newArchivedCount: number;
  totalArchivedCount: number;
  chunkId?: string;
  error?: string;
} {
  if (!Array.isArray(overflowEntries) || overflowEntries.length === 0) {
    const readSummary = () => readAuditArchiveSummary(auditArchiveDir, 0, null, 500, nativeDirectory);
    const summary = nativeTransactions ? nativeTransactions.runWithConsistentReadSnapshot(readSummary) : readSummary();
    return {
      ok: true,
      newArchivedCount: 0,
      totalArchivedCount: summary.archived_entries_total,
    };
  }

  try {
    if (nativeDirectory && !nativeTransactions) {
      throw new Error('Native audit archive publication requires the shared transaction coordinator.');
    }
    if (!nativeDirectory) fs.mkdirSync(auditArchiveDir, { recursive: true });
    const indexPath = path.join(auditArchiveDir, 'audit-index.json');
    const readArchiveBase = () => {
      // Read the index bytes once and derive both the parsed chunk list and the
      // commit CAS from that exact image. Reading the index twice could pair a
      // stale chunk list with a newer CAS value and silently drop a concurrent
      // archive writer's chunk.
      const existingIndexBytes = nativeDirectory
        ? (nativeDirectory.list().includes('audit-index.json')
          ? readNativeBackupFile(nativeDirectory, 'audit-index.json', 4 * 1024 * 1024)
          : null)
        : null;
      const existingIndex = nativeDirectory
        ? (existingIndexBytes
          ? parseAuditArchiveIndexValue(JSON.parse(existingIndexBytes.toString('utf8')) as unknown)
          : null)
        : readAuditArchiveIndex(indexPath);
      const chunks = existingIndex ? [...existingIndex.chunks] : [];
      const knownIds = new Set<string>();
      for (const meta of chunks.slice(-25)) {
        const safeName = path.basename(meta.filename);
        const chunkPath = path.join(auditArchiveDir, safeName);
        if (safeName !== meta.filename || (!nativeDirectory && !fs.existsSync(chunkPath)) ||
            (nativeDirectory && !nativeDirectory.list().includes(safeName))) continue;
        try {
          const chunkRaw = nativeDirectory
            ? readNativeBackupFile(nativeDirectory, safeName, MAX_BACKUP_PLAINTEXT_BYTES)
            : readRegularFileNoFollow(chunkPath, MAX_BACKUP_PLAINTEXT_BYTES);
          const validatedEntries = parseAuditArchiveChunkBytes(chunkRaw, meta);
          for (const entry of validatedEntries) knownIds.add(entry.id);
        } catch {
          // Ignore non-recent read errors during deduplication hint pass
        }
      }
      return { existingIndexBytes, existingIndex, chunks, knownIds };
    };
    const { existingIndexBytes, existingIndex, chunks, knownIds } = nativeTransactions
      ? nativeTransactions.runWithConsistentReadSnapshot(readArchiveBase)
      : readArchiveBase();

    // Deduplicate against the snapshot's recent chunks and within the overflow batch

    const dedupedBatch: AuditLogEntry[] = [];
    for (const entry of overflowEntries) {
      if (!entry || typeof entry.id !== 'string' || knownIds.has(entry.id)) continue;
      knownIds.add(entry.id);
      dedupedBatch.push(entry);
    }

    if (dedupedBatch.length === 0) {
      return {
        ok: true,
        newArchivedCount: 0,
        totalArchivedCount: existingIndex?.total_archived_entries || 0,
      };
    }
    const validatedBatch = validateAuditArchiveEntries(dedupedBatch);

    const now = new Date().toISOString();
    const safeTs = now.replace(/[:.]/g, '-');
    const chunkId = `audit_chunk_${safeTs}_${crypto.randomBytes(3).toString('hex')}`;
    const filename = `${chunkId}.json`;
    const chunkPath = path.join(auditArchiveDir, filename);

    const sortedTimestamps = validatedBatch
      .map((entry) => entry.created_at)
      .sort((a, b) => Date.parse(a) - Date.parse(b));

    const chunkPayload: AuditArchiveChunkPayload = {
      chunk_id: chunkId,
      created_at: now,
      entry_count: dedupedBatch.length,
      entries: dedupedBatch,
    };
    const chunkJson = JSON.stringify(chunkPayload, null, 2);
    const expectedChunkSha = sha256Hex(chunkJson);
    const chunkBytes = Buffer.from(chunkJson, 'utf-8');
    if (nativeDirectory && nativeTransactions) {
      // Chunk and index become visible under one durable journal; a restart
      // either completes the pair or preserves the journal as unresolved.
      nativeTransactions.commit([
        { name: filename, bytes: chunkBytes, expectedCurrentSha256: null },
        { name: 'audit-index.json', bytes: Buffer.from(JSON.stringify({
          format: AUDIT_ARCHIVE_FORMAT,
          updated_at: now,
          total_archived_entries: chunks.reduce((sum, c) => sum + Number(c.entry_count || 0), 0) + dedupedBatch.length,
          chunks: [...chunks, {
            chunk_id: chunkId,
            filename,
            created_at: now,
            entry_count: dedupedBatch.length,
            sha256: expectedChunkSha,
            oldest_created_at: sortedTimestamps[0] || now,
            newest_created_at: sortedTimestamps[sortedTimestamps.length - 1] || now,
          }],
        }, null, 2)), expectedCurrentSha256: existingIndexBytes ? sha256Hex(existingIndexBytes) : null },
      ]);
    } else {
      atomicWriteFile(chunkPath, chunkJson);
      onPhase?.('after_chunk_published_before_index');
    }

    const newChunkMeta: AuditArchiveChunkMeta = {
      chunk_id: chunkId,
      filename,
      created_at: now,
      entry_count: validatedBatch.length,
      sha256: expectedChunkSha,
      oldest_created_at: sortedTimestamps[0] || now,
      newest_created_at: sortedTimestamps[sortedTimestamps.length - 1] || now,
    };
    const totalArchived = chunks.reduce((sum, c) => sum + Number(c.entry_count || 0), 0) + dedupedBatch.length;
    const nextIndex: AuditArchiveIndex = {
      format: AUDIT_ARCHIVE_FORMAT,
      updated_at: now,
      total_archived_entries: totalArchived,
      chunks: [...chunks, newChunkMeta],
    };
    const indexJson = JSON.stringify(nextIndex, null, 2);
    const expectedIndexSha = sha256Hex(indexJson);
    if (!nativeDirectory) atomicWriteFile(indexPath, indexJson);

    // Read the immutable chunk and its committed index together. Native reads
    // use the shared snapshot fence; legacy mode reads only after index publish.
    const readPublishedPair = () => ({
      chunkBytes: nativeDirectory
        ? readNativeBackupFile(nativeDirectory, filename, MAX_BACKUP_PLAINTEXT_BYTES)
        : readRegularFileNoFollow(chunkPath, MAX_BACKUP_PLAINTEXT_BYTES),
      indexBytes: nativeDirectory
        ? readNativeBackupFile(nativeDirectory, 'audit-index.json', 4 * 1024 * 1024)
        : fs.readFileSync(indexPath),
    });
    const publishedPair = nativeTransactions && nativeDirectory
      ? nativeTransactions.runWithConsistentReadSnapshot(readPublishedPair)
      : readPublishedPair();
    const diskChunkBytes = publishedPair.chunkBytes;
    if (sha256Hex(diskChunkBytes) !== expectedChunkSha) {
      throw new Error('Audit archive chunk SHA-256 verification failed after write.');
    }
    const readBackEntries = parseAuditArchiveChunkBytes(diskChunkBytes, newChunkMeta);
    if (readBackEntries.length !== validatedBatch.length) {
      throw new Error('Audit archive chunk read-back entry count mismatch.');
    }
    const indexReadback = publishedPair.indexBytes;
    if (nativeDirectory) {
      const readbackIndex = parseAuditArchiveIndexValue(JSON.parse(indexReadback.toString('utf8')) as unknown);
      const publishedMeta = readbackIndex.chunks.find(meta => meta.chunk_id === chunkId);
      if (!publishedMeta || publishedMeta.filename !== filename || publishedMeta.sha256 !== expectedChunkSha ||
          publishedMeta.entry_count !== validatedBatch.length) {
        throw new Error('Audit archive index read-back does not contain the exact published chunk.');
      }
    } else if (sha256Hex(indexReadback) !== expectedIndexSha) {
      throw new Error('Audit archive index SHA-256 verification failed after write.');
    }

    return {
      ok: true,
      newArchivedCount: dedupedBatch.length,
      totalArchivedCount: totalArchived,
      chunkId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Audit overflow archival failed.';
    return {
      ok: false,
      newArchivedCount: 0,
      totalArchivedCount: 0,
      error: msg,
    };
  }
}

export function readAuditArchiveSummary(
  auditArchiveDir: string,
  activeLogCount: number,
  lastArchiveError: string | null,
  retentionCeiling = 500,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): AuditArchiveStatus {
  if (nativeTransactions) {
    return nativeTransactions.runWithConsistentReadSnapshot(() =>
      readAuditArchiveSummary(auditArchiveDir, activeLogCount, lastArchiveError, retentionCeiling, nativeDirectory),
    );
  }
  const indexPath = path.join(auditArchiveDir, 'audit-index.json');
  try {
    const idx = readAuditArchiveIndex(indexPath, nativeDirectory);
    if (!idx) {
      return {
        archive_dir: auditArchiveDir,
        active_log_count: activeLogCount,
        retention_ceiling: retentionCeiling,
        archived_chunks_count: 0,
        archived_entries_total: 0,
        last_archived_at: null,
        last_archive_error: lastArchiveError,
      };
    }
    return {
      archive_dir: auditArchiveDir,
      active_log_count: activeLogCount,
      retention_ceiling: retentionCeiling,
      archived_chunks_count: idx.chunks.length,
      archived_entries_total: idx.total_archived_entries,
      last_archived_at: idx.updated_at,
      last_archive_error: lastArchiveError,
    };
  } catch (err) {
    return {
      archive_dir: auditArchiveDir,
      active_log_count: activeLogCount,
      retention_ceiling: retentionCeiling,
      archived_chunks_count: 0,
      archived_entries_total: 0,
      last_archived_at: null,
      last_archive_error:
        lastArchiveError || (err instanceof Error ? err.message : 'Unable to read audit archive index.'),
    };
  }
}

export function readArchivedAuditEntries(
  auditArchiveDir: string,
  limit = 200,
  nativeDirectory?: NativeReceiptDirectoryCapability,
  nativeTransactions?: NativeStoreTransactionCoordinator,
): { entries: AuditLogEntry[]; errors: string[] } {
  if (nativeTransactions) {
    return nativeTransactions.runWithConsistentReadSnapshot(() =>
      readArchivedAuditEntries(auditArchiveDir, limit, nativeDirectory),
    );
  }
  const indexPath = path.join(auditArchiveDir, 'audit-index.json');
  const entries: AuditLogEntry[] = [];
  const errors: string[] = [];

  try {
    const idx = readAuditArchiveIndex(indexPath, nativeDirectory);
    if (!idx) return { entries: [], errors: [] };

    const newestFirstChunks = [...idx.chunks].reverse();
    for (const meta of newestFirstChunks) {
      if (entries.length >= limit) break;
      const safeName = path.basename(meta.filename);
      const chunkPath = path.join(auditArchiveDir, safeName);
      if (safeName !== meta.filename || (!nativeDirectory && !fs.existsSync(chunkPath)) ||
          (nativeDirectory && !nativeDirectory.list().includes(safeName))) {
        errors.push(`Missing audit archive chunk ${meta.filename}.`);
        continue;
      }
      const chunkBytes = nativeDirectory
        ? readNativeBackupFile(nativeDirectory, safeName, MAX_BACKUP_PLAINTEXT_BYTES)
        : fs.readFileSync(chunkPath);
      const actualSha = sha256Hex(chunkBytes);
      if (actualSha !== meta.sha256) {
        errors.push(`SHA-256 verification failed for audit archive chunk ${meta.filename}.`);
        continue;
      }
      const validatedEntries = parseAuditArchiveChunkBytes(chunkBytes, meta);
      for (const item of validatedEntries) {
        entries.push(item);
        if (entries.length >= limit) break;
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Unable to read archived audit logs.');
  }

  return { entries, errors };
}

export function archiveDisplacedCheckpointRecords(
  displacedDir: string,
  params: {
    checkpointId: string;
    ecosystemFace: PrimaryEcosystemId;
    actorEmail: string;
    displacedDescendants: DescendantApp[];
    preservedUcreRecords: UcreCreationDna[];
    preservedCreationOverrides: Record<string, unknown>;
    preservedRecoinWallets: RecoinWallet[];
    conflictReport: CheckpointConflictReport;
    nativeDirectory?: NativeReceiptDirectoryCapability;
    nativeTransactions?: NativeStoreTransactionCoordinator;
  }
): { ok: boolean; meta?: DisplacedCheckpointArchiveMeta; error?: string } {
  try {
    if (params.nativeDirectory && !params.nativeTransactions) {
      throw new Error('Native displaced-checkpoint publication requires the shared transaction coordinator.');
    }
    if (!params.nativeDirectory) fs.mkdirSync(displacedDir, { recursive: true });
    const now = new Date().toISOString();
    const safeTs = now.replace(/[:.]/g, '-');
    const id = `dcp_${safeTs}_${crypto.randomBytes(3).toString('hex')}`;
    const archiveFilename = `${id}.json.gz`;
    const manifestFilename = `${id}.manifest.json`;

    const payload = {
      id,
      checkpoint_id: params.checkpointId,
      ecosystem_face: params.ecosystemFace,
      archived_at: now,
      actor_email: params.actorEmail,
      conflict_report: params.conflictReport,
      displaced_descendants: params.displacedDescendants,
      preserved_ucre_records: params.preservedUcreRecords,
      preserved_creation_overrides: params.preservedCreationOverrides,
      preserved_recoin_wallets: params.preservedRecoinWallets,
    };
    const rawBuf = Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
    if (rawBuf.length > MAX_BACKUP_PLAINTEXT_BYTES) {
      throw new Error('Displaced checkpoint archive exceeds the configured plaintext size limit.');
    }
    const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
    if (gzBuf.length > MAX_BACKUP_COMPRESSED_BYTES) {
      throw new Error('Displaced checkpoint archive exceeds the configured compressed size limit.');
    }
    const archiveSha = sha256Hex(gzBuf);

    const archivePath = path.join(displacedDir, archiveFilename);
    const manifestPath = path.join(displacedDir, manifestFilename);
    const meta: DisplacedCheckpointArchiveMeta = {
      id,
      checkpoint_id: params.checkpointId,
      ecosystem_face: params.ecosystemFace,
      created_at: now,
      actor_email: params.actorEmail,
      archive_filename: archiveFilename,
      manifest_filename: manifestFilename,
      displaced_descendants_count: params.displacedDescendants.length,
      preserved_ucre_count: params.preservedUcreRecords.length,
      preserved_override_count: Object.keys(params.preservedCreationOverrides).length,
      archive_sha256: archiveSha,
    };
    const manifestBytes = Buffer.from(JSON.stringify(meta, null, 2), 'utf-8');
    if (params.nativeDirectory && params.nativeTransactions) {
      params.nativeTransactions.commit([
        { name: archiveFilename, bytes: gzBuf, expectedCurrentSha256: null },
        { name: manifestFilename, bytes: manifestBytes, expectedCurrentSha256: null },
      ]);
    } else {
      atomicWriteFile(archivePath, gzBuf);
      atomicWriteFile(manifestPath, manifestBytes);
    }

    const archiveReadback = params.nativeDirectory
      ? readNativeBackupFile(params.nativeDirectory, archiveFilename, MAX_BACKUP_COMPRESSED_BYTES)
      : readRegularFileNoFollow(archivePath, MAX_BACKUP_COMPRESSED_BYTES);
    if (sha256Hex(archiveReadback) !== archiveSha) {
      throw new Error('Displaced checkpoint archive SHA-256 verification failed after write.');
    }
    const verifyParsed = JSON.parse(
      zlib.gunzipSync(archiveReadback, { maxOutputLength: MAX_BACKUP_PLAINTEXT_BYTES }).toString('utf-8')
    ) as { displaced_descendants?: unknown[] };
    if (
      !Array.isArray(verifyParsed.displaced_descendants) ||
      verifyParsed.displaced_descendants.length !== params.displacedDescendants.length
    ) {
      throw new Error('Displaced checkpoint archive verification count mismatch.');
    }

    const manifestReadback = params.nativeDirectory
      ? readNativeBackupFile(params.nativeDirectory, manifestFilename, 1024 * 1024)
      : readRegularFileNoFollow(manifestPath, 1024 * 1024);
    if (!manifestReadback.equals(manifestBytes)) {
      throw new Error('Displaced checkpoint manifest read-back differs from the committed metadata.');
    }
    return { ok: true, meta };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to archive displaced checkpoint records.',
    };
  }
}
