import fs from 'node:fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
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

/**
 * Flush a directory entry after rename/link/unlink operations.
 * I/O, capacity, permission, unknown, and unsupported-operation errors all
 * propagate. Unsupported directory fsync is a fail-closed durability blocker.
 */
export function fsyncDirectoryEntry(dir: string, sync: (fd: number) => void = fs.fsyncSync): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, 'r');
    sync(fd);
    return;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err
      ? String((err as NodeJS.ErrnoException).code)
      : '';
    if (['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code)) {
      const unsupported = new Error('Directory fsync is unsupported; backup durability cannot be confirmed.') as NodeJS.ErrnoException;
      unsupported.code = 'DIR_FSYNC_UNSUPPORTED';
      (unsupported as NodeJS.ErrnoException & { cause?: unknown }).cause = err;
      throw unsupported;
    }
    throw err;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function atomicWriteFile(targetPath: string, content: string | Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `${base}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
  );
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    fs.renameSync(tmpPath, targetPath);

    // A real directory durability failure is not safe to silently ignore.
    fsyncDirectoryEntry(dir);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore cleanup close errors
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup errors
    }
    throw err;
  }
}

/**
 * Atomically publishes a new file without replacing any existing path.
 * The temporary file is fully written and fsynced before a same-directory
 * hard link creates the final name. Filesystems without hard-link support
 * fail closed rather than falling back to an overwrite-capable rename.
 */
export function atomicCreateFile(targetPath: string, content: string | Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `${base}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(8).toString('hex')}`
  );
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;

  let fd: number | null = null;
  let published = false;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    // linkSync is an atomic create-if-absent operation; EEXIST never replaces
    // an existing backup or manifest.
    fs.linkSync(tmpPath, targetPath);
    published = true;

    // Persist the newly published directory entry before removing the
    // temporary hard-link name. On a real fsync failure, leave both names in
    // place so recovery can inspect the content; never delete the published file.
    fsyncDirectoryEntry(dir);

    // Remove only this function's temporary name.
    fs.unlinkSync(tmpPath);
    fsyncDirectoryEntry(dir);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Preserve the original error.
      }
    }
    if (!published) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Preserve the original error and never touch the final target.
      }
    }
    throw err;
  }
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
  reason: string
): QuarantinedFileInfo | null {
  if (!fs.existsSync(dataFile)) return null;
  fs.mkdirSync(quarantineDir, { recursive: true });
  const now = new Date().toISOString();
  const safeTs = now.replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const filename = `state-corrupt-${safeTs}-${suffix}.json`;
  const destPath = path.join(quarantineDir, filename);

  const rawBuf = fs.readFileSync(dataFile);
  const digest = sha256Hex(rawBuf);

  try {
    fs.renameSync(dataFile, destPath);
  } catch {
    // Fallback if rename across mounts fails: copy safely first, then remove corrupt source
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

export function listQuarantinedFiles(quarantineDir: string): QuarantinedFileInfo[] {
  if (!fs.existsSync(quarantineDir)) return [];
  const entries = fs.readdirSync(quarantineDir);
  const results: QuarantinedFileInfo[] = [];

  for (const name of entries) {
    if (!name.endsWith('.meta.json')) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(quarantineDir, name), 'utf-8')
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


export function createBackupBundle(params: {
  state: unknown;
  trigger: BackupTriggerKind;
  actorEmail: string;
  backupDir: string;
  reason: string;
  note?: string | null;
  preOperationAction?: string | null;
}): BackupManifest {
  const { state, trigger, actorEmail, backupDir, reason, note = null, preOperationAction = null } = params;
  fs.mkdirSync(backupDir, { recursive: true });

  const now = new Date().toISOString();
  const safeTs = now.replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(16).toString('hex');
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

  atomicCreateFile(path.join(backupDir, archiveFilename), gzBuf);
  atomicCreateFile(path.join(backupDir, `${id}.manifest.json`), JSON.stringify(manifest, null, 2));
  // Owner preservation policy: backups are append-only. Never prune or unlink older
  // backup archives/manifests automatically. Capacity management must pause new
  // backup creation or request Owner-approved storage expansion, not delete history.
  return manifest;
}

/**
 * Read a backup file without following a symlink and only from the resolved
 * backup directory. The opened inode must match the lstat result.
 */
function readBackupFileNoFollow(backupDir: string, filename: string, maxBytes = Number.MAX_SAFE_INTEGER): Buffer {
  if (!filename || filename !== path.basename(filename) || filename.includes('\\\\') || filename.includes('..')) {
    throw new Error('Rejected unsafe backup filename.');
  }
  const realDir = fs.realpathSync(backupDir);
  const dirStat = fs.statSync(realDir);
  if (!dirStat.isDirectory()) throw new Error('Backup path is not a directory.');
  const target = path.resolve(realDir, filename);
  const relative = path.relative(realDir, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Backup file escaped the backup directory.');
  }
  const before = fs.lstatSync(target);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error('Backup entry is not a regular non-symlink file.');
  }
  if (before.size > maxBytes) throw new Error('Backup file exceeds the configured read-size limit.');
  const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(target, fs.constants.O_RDONLY | noFollow);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error('Backup file changed while it was being opened.');
    }
    if (opened.size > maxBytes) throw new Error('Backup file exceeds the configured read-size limit.');
    const content = fs.readFileSync(fd);
    if (content.length > maxBytes) throw new Error('Backup file grew beyond the configured read-size limit.');
    return content;
  } finally {
    fs.closeSync(fd);
  }
}

export function listBackupManifests(backupDir: string): BackupManifest[] {
  if (!fs.existsSync(backupDir)) return [];
  const entries = fs.readdirSync(backupDir);
  const manifests: BackupManifest[] = [];

  for (const name of entries) {
    if (!name.endsWith('.manifest.json')) continue;
    try {
      const id = name.slice(0, -'.manifest.json'.length);
      if (!SAFE_BACKUP_ID_REGEX.test(id) || name !== `${id}.manifest.json`) continue;
      const parsed = JSON.parse(readBackupFileNoFollow(backupDir, name).toString('utf-8')) as BackupManifest;
      if (
        parsed &&
        parsed.id === id &&
        parsed.archive_filename === `${id}.json.gz` &&
        typeof parsed.archive_sha256 === 'string' &&
        /^[a-f0-9]{64}$/i.test(parsed.archive_sha256) &&
        typeof parsed.state_sha256 === 'string' &&
        /^[a-f0-9]{64}$/i.test(parsed.state_sha256)
      ) {
        manifests.push(parsed);
      }
    } catch {
      // Skip malformed manifest sidecars without affecting others
    }
  }

  return manifests.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

function verifyBackupSnapshot(
  backupId: string,
  backupDir: string
): { report: BackupVerificationReport; state: unknown | null } {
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
      report: {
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
      },
      state: null,
    };
  }

  const manifestPath = path.join(backupDir, `${backupId}.manifest.json`);
  try {
    if (!fs.existsSync(manifestPath)) {
      throw new Error('Manifest sidecar file does not exist.');
    }
    const parsedManifest = JSON.parse(readBackupFileNoFollow(backupDir, `${backupId}.manifest.json`).toString('utf-8')) as BackupManifest;
    if (
      !parsedManifest ||
      parsedManifest.id !== backupId ||
      parsedManifest.archive_filename !== `${backupId}.json.gz` ||
      typeof parsedManifest.archive_sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(parsedManifest.archive_sha256) ||
      typeof parsedManifest.state_sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(parsedManifest.state_sha256)
    ) {
      throw new Error('Manifest sidecar failed strict identity or checksum validation.');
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
    const safeArchiveName = `${backupId}.json.gz`;
    const archivePath = path.join(backupDir, safeArchiveName);
    if (manifest.archive_filename !== safeArchiveName || !fs.existsSync(archivePath)) {
      const msg = `Archive file ${manifest.archive_filename} not found.`;
      errors.push(msg);
      checks.push({ name: 'archive_exists', passed: false, detail: msg });
    } else {
      archiveExists = true;
      checks.push({
        name: 'archive_exists',
        passed: true,
        detail: `Archive ${safeArchiveName} present on disk.`,
      });

      try {
        gzBuf = readBackupFileNoFollow(backupDir, safeArchiveName);
        const actualArchiveSha = sha256Hex(gzBuf);
        if (actualArchiveSha === manifest.archive_sha256) {
          archiveChecksumOk = true;
          checks.push({
            name: 'archive_sha256',
            passed: true,
            detail: `Archive SHA-256 verified (${actualArchiveSha.slice(0, 12)}...).`,
          });
        } else {
          const msg = `Archive SHA-256 mismatch: expected ${manifest.archive_sha256}, got ${actualArchiveSha}.`;
          errors.push(msg);
          checks.push({ name: 'archive_sha256', passed: false, detail: msg });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to safely open backup archive.';
        errors.push(msg);
        checks.push({ name: 'archive_read', passed: false, detail: msg });
      }
    }
  }

  let rawBuf: Buffer | null = null;
  if (gzBuf && archiveChecksumOk) {
    try {
      rawBuf = zlib.gunzipSync(gzBuf);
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

  // Manifests are immutable. Verification outcomes are returned to the caller;
  // they must not rewrite or replace the original manifest bytes. A separate
  // append-only receipt can be introduced without changing backup identity.

  return { report, state: validAndRecoverable ? parsedState : null };
}

export function verifyBackupRestorability(
  backupId: string,
  backupDir: string
): BackupVerificationReport {
  return verifyBackupSnapshot(backupId, backupDir).report;
}

export function readVerifiedBackupState<T>(
  backupId: string,
  backupDir: string,
  validateState: (obj: unknown) => obj is T,
  expectedState?: unknown
): { state: T; report: BackupVerificationReport } | null {
  const snapshot = verifyBackupSnapshot(backupId, backupDir);
  if (!snapshot.report.valid_and_recoverable || snapshot.state === null) return null;
  if (!validateState(snapshot.state)) return null;
  if (
    expectedState !== undefined &&
    sha256Hex(JSON.stringify(snapshot.state, null, 2)) !== sha256Hex(JSON.stringify(expectedState, null, 2))
  ) return null;
  return { state: snapshot.state, report: snapshot.report };
}

export function recoverStateFromBackups<T>(params: {
  lastGoodFile: string;
  backupDir: string;
  validateState: (obj: unknown) => obj is T;
}): {
  recoveredState: T;
  source: 'last_good' | 'backup_archive';
  backupId: string | null;
  verification: BackupVerificationReport | null;
} | null {
  const { lastGoodFile, backupDir, validateState } = params;

  if (fs.existsSync(lastGoodFile)) {
    try {
      const raw = fs.readFileSync(lastGoodFile, 'utf-8');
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
  }

  const manifests = listBackupManifests(backupDir);
  for (const m of manifests) {
    try {
      const loaded = readVerifiedBackupState(m.id, backupDir, validateState);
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
}): { cleanedCount: number; cleanedDirs: string[]; errors: string[] } {
  const { stagingRootDir, activeStageDirs, maxAgeMs = 0 } = params;
  const resolvedRoot = path.resolve(stagingRootDir);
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
  /^(active_?session_?tokens?|session_?tokens?|api_?keys?|gemini_?api_?key|service_?role_?key|supabase_?service_?role_?key|supabase_?anon_?key|signing_?secrets?|vault_?secrets?|server_?credentials|access_?tokens?|refresh_?tokens?|private_?keys?|env_?secrets?)$/i;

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
  validateState: (obj: unknown) => obj is T;
}): {
  ok: boolean;
  bundle?: EncryptedBackupBundle;
  state?: T;
  stagedFilePath?: string;
  stagedDir?: string;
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
  let stagedPayloadSha = actualPlainSha;
  let tmpdirRoundtripOk = false;
  try {
    const baseTmp = params.stagingRootDir || os.tmpdir();
    fs.mkdirSync(baseTmp, { recursive: true });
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
    tmpdirRoundtripOk = true;
    checks.push({
      name: 'isolated_tmpdir_staging',
      passed: true,
      detail: 'Staged decrypted state atomically inside isolated staging directory and verified chunked SHA-256.',
    });
  } catch (err) {
    rawBuf = null;
    const msg = `Isolated staging failed: ${err instanceof Error ? err.message : 'unknown error'}`;
    errors.push(msg);
    checks.push({ name: 'isolated_tmpdir_staging', passed: false, detail: msg });
    if (stagedDir) {
      try {
        fs.rmSync(stagedDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup error
      }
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
      fs.rmSync(stagedDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
    stagedDir = null;
    stagedFilePath = null;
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

function readAuditArchiveIndex(indexPath: string): AuditArchiveIndex | null {
  if (!fs.existsSync(indexPath)) return null;
  const raw = fs.readFileSync(indexPath, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<AuditArchiveIndex>;
  if (
    !parsed ||
    parsed.format !== AUDIT_ARCHIVE_FORMAT ||
    !Array.isArray(parsed.chunks)
  ) {
    throw new Error('Audit archive index failed structural validation.');
  }
  return {
    format: AUDIT_ARCHIVE_FORMAT,
    updated_at: String(parsed.updated_at || new Date().toISOString()),
    total_archived_entries: Number(parsed.total_archived_entries || 0),
    chunks: parsed.chunks,
  };
}

export function archiveOverflowAuditEntries(
  auditArchiveDir: string,
  overflowEntries: AuditLogEntry[]
): {
  ok: boolean;
  newArchivedCount: number;
  totalArchivedCount: number;
  chunkId?: string;
  error?: string;
} {
  if (!Array.isArray(overflowEntries) || overflowEntries.length === 0) {
    const summary = readAuditArchiveSummary(auditArchiveDir, 0, null);
    return {
      ok: true,
      newArchivedCount: 0,
      totalArchivedCount: summary.archived_entries_total,
    };
  }

  try {
    fs.mkdirSync(auditArchiveDir, { recursive: true });
    const indexPath = path.join(auditArchiveDir, 'audit-index.json');
    const existingIndex = readAuditArchiveIndex(indexPath);
    const chunks = existingIndex ? [...existingIndex.chunks] : [];

    // Deduplicate against recent existing chunks and within the overflow batch
    const knownIds = new Set<string>();
    for (const meta of chunks.slice(-25)) {
      const safeName = path.basename(meta.filename);
      const chunkPath = path.join(auditArchiveDir, safeName);
      if (safeName !== meta.filename || !fs.existsSync(chunkPath)) continue;
      try {
        const parsedChunk = JSON.parse(fs.readFileSync(chunkPath, 'utf-8')) as Partial<AuditArchiveChunkPayload>;
        if (Array.isArray(parsedChunk.entries)) {
          for (const e of parsedChunk.entries) {
            if (e && typeof e.id === 'string') knownIds.add(e.id);
          }
        }
      } catch {
        // Ignore non-recent read errors during deduplication hint pass
      }
    }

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

    const now = new Date().toISOString();
    const safeTs = now.replace(/[:.]/g, '-');
    const chunkId = `audit_chunk_${safeTs}_${crypto.randomBytes(3).toString('hex')}`;
    const filename = `${chunkId}.json`;
    const chunkPath = path.join(auditArchiveDir, filename);

    const sortedTimestamps = dedupedBatch
      .map((e) => e.created_at)
      .filter((t) => typeof t === 'string' && t.length > 0)
      .sort();

    const chunkPayload: AuditArchiveChunkPayload = {
      chunk_id: chunkId,
      created_at: now,
      entry_count: dedupedBatch.length,
      entries: dedupedBatch,
    };
    const chunkJson = JSON.stringify(chunkPayload, null, 2);
    const expectedChunkSha = sha256Hex(chunkJson);
    atomicWriteFile(chunkPath, chunkJson);

    // Mandatory read-back verification before truncating active state
    const diskChunkSha = hashFileSha256Sync(chunkPath);
    if (diskChunkSha !== expectedChunkSha) {
      throw new Error('Audit archive chunk SHA-256 verification failed after write.');
    }
    const readBackChunk = JSON.parse(fs.readFileSync(chunkPath, 'utf-8')) as AuditArchiveChunkPayload;
    if (!Array.isArray(readBackChunk.entries) || readBackChunk.entries.length !== dedupedBatch.length) {
      throw new Error('Audit archive chunk read-back entry count mismatch.');
    }

    const newChunkMeta: AuditArchiveChunkMeta = {
      chunk_id: chunkId,
      filename,
      created_at: now,
      entry_count: dedupedBatch.length,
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
    atomicWriteFile(indexPath, indexJson);
    if (hashFileSha256Sync(indexPath) !== expectedIndexSha) {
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
  retentionCeiling = 500
): AuditArchiveStatus {
  const indexPath = path.join(auditArchiveDir, 'audit-index.json');
  try {
    const idx = readAuditArchiveIndex(indexPath);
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
  limit = 200
): { entries: AuditLogEntry[]; errors: string[] } {
  const indexPath = path.join(auditArchiveDir, 'audit-index.json');
  const entries: AuditLogEntry[] = [];
  const errors: string[] = [];

  try {
    const idx = readAuditArchiveIndex(indexPath);
    if (!idx) return { entries: [], errors: [] };

    const newestFirstChunks = [...idx.chunks].reverse();
    for (const meta of newestFirstChunks) {
      if (entries.length >= limit) break;
      const safeName = path.basename(meta.filename);
      const chunkPath = path.join(auditArchiveDir, safeName);
      if (safeName !== meta.filename || !fs.existsSync(chunkPath)) {
        errors.push(`Missing audit archive chunk ${meta.filename}.`);
        continue;
      }
      const actualSha = hashFileSha256Sync(chunkPath);
      if (actualSha !== meta.sha256) {
        errors.push(`SHA-256 verification failed for audit archive chunk ${meta.filename}.`);
        continue;
      }
      const payload = JSON.parse(fs.readFileSync(chunkPath, 'utf-8')) as AuditArchiveChunkPayload;
      if (Array.isArray(payload.entries)) {
        for (const item of payload.entries) {
          entries.push(item);
          if (entries.length >= limit) break;
        }
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Unable to read archived audit logs.');
  }

  return { entries, errors };
}

const MAX_DISPLACED_ARCHIVE_COMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_DISPLACED_ARCHIVE_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

export interface DisplacedCheckpointArchivePayload {
  id: string;
  checkpoint_id: string;
  ecosystem_face: PrimaryEcosystemId;
  archived_at: string;
  actor_email: string;
  conflict_report: CheckpointConflictReport;
  displaced_descendants: DescendantApp[];
  preserved_ucre_records: UcreCreationDna[];
  preserved_creation_overrides: Record<string, unknown>;
  preserved_recoin_wallets: RecoinWallet[];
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
  }
): { ok: boolean; meta?: DisplacedCheckpointArchiveMeta; error?: string } {
  try {
    fs.mkdirSync(displacedDir, { recursive: true });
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
    if (rawBuf.length > MAX_DISPLACED_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new Error('Displaced checkpoint archive exceeds the uncompressed-size limit.');
    }
    const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
    if (gzBuf.length > MAX_DISPLACED_ARCHIVE_COMPRESSED_BYTES) {
      throw new Error('Displaced checkpoint archive exceeds the compressed-size limit.');
    }
    const archiveSha = sha256Hex(gzBuf);

    const archivePath = path.join(displacedDir, archiveFilename);
    atomicCreateFile(archivePath, gzBuf);

    // Read-back verification before declaring success
    if (hashFileSha256Sync(archivePath) !== archiveSha) {
      throw new Error('Displaced checkpoint archive SHA-256 verification failed after write.');
    }
    const verifyGzip = readBackupFileNoFollow(displacedDir, archiveFilename, MAX_DISPLACED_ARCHIVE_COMPRESSED_BYTES);
    const verifyParsed = JSON.parse(zlib.gunzipSync(verifyGzip, { maxOutputLength: MAX_DISPLACED_ARCHIVE_UNCOMPRESSED_BYTES }).toString('utf-8')) as {
      displaced_descendants?: unknown[];
    };
    if (
      !Array.isArray(verifyParsed.displaced_descendants) ||
      verifyParsed.displaced_descendants.length !== params.displacedDescendants.length
    ) {
      throw new Error('Displaced checkpoint archive verification count mismatch.');
    }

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
      preserved_wallet_count: params.preservedRecoinWallets.length,
      archive_sha256: archiveSha,
    };
    atomicCreateFile(path.join(displacedDir, manifestFilename), JSON.stringify(meta, null, 2));
    return { ok: true, meta };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to archive displaced checkpoint records.',
    };
  }
}

/**
 * Reads a displaced-checkpoint archive only after verifying its manifest,
 * safe filenames, compressed digest, bounded decompression, payload identity,
 * and every record count represented by the manifest.
 */
export function readDisplacedCheckpointArchive(
  displacedDir: string,
  archiveId: string
): { ok: boolean; meta?: DisplacedCheckpointArchiveMeta; payload?: DisplacedCheckpointArchivePayload; error?: string } {
  try {
    if (!/^dcp_[A-Za-z0-9_-]{1,128}$/.test(archiveId)) {
      throw new Error('Invalid displaced-checkpoint archive identifier.');
    }
    const manifestFilename = `${archiveId}.manifest.json`;
    const manifestRaw = readBackupFileNoFollow(displacedDir, manifestFilename, 1024 * 1024);
    const parsedMeta = JSON.parse(manifestRaw.toString('utf-8')) as Partial<DisplacedCheckpointArchiveMeta>;
    if (
      !parsedMeta ||
      parsedMeta.id !== archiveId ||
      parsedMeta.manifest_filename !== manifestFilename ||
      parsedMeta.archive_filename !== `${archiveId}.json.gz` ||
      typeof parsedMeta.checkpoint_id !== 'string' ||
      !parsedMeta.checkpoint_id ||
      (parsedMeta.ecosystem_face !== 'positive' && parsedMeta.ecosystem_face !== 'negative') ||
      typeof parsedMeta.created_at !== 'string' ||
      !Number.isFinite(Date.parse(parsedMeta.created_at)) ||
      typeof parsedMeta.actor_email !== 'string' ||
      !parsedMeta.actor_email.includes('@') ||
      !Number.isSafeInteger(parsedMeta.displaced_descendants_count) || (parsedMeta.displaced_descendants_count ?? -1) < 0 ||
      !Number.isSafeInteger(parsedMeta.preserved_ucre_count) || (parsedMeta.preserved_ucre_count ?? -1) < 0 ||
      !Number.isSafeInteger(parsedMeta.preserved_override_count) || (parsedMeta.preserved_override_count ?? -1) < 0 ||
      (parsedMeta.preserved_wallet_count !== undefined &&
        (!Number.isSafeInteger(parsedMeta.preserved_wallet_count) || parsedMeta.preserved_wallet_count < 0)) ||
      typeof parsedMeta.archive_sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(parsedMeta.archive_sha256)
    ) {
      throw new Error('Displaced-checkpoint archive manifest failed strict schema validation.');
    }

    const meta = parsedMeta as DisplacedCheckpointArchiveMeta;
    const compressed = readBackupFileNoFollow(displacedDir, meta.archive_filename, MAX_DISPLACED_ARCHIVE_COMPRESSED_BYTES);
    if (sha256Hex(compressed) !== meta.archive_sha256) {
      throw new Error('Displaced-checkpoint archive SHA-256 verification failed.');
    }
    const raw = zlib.gunzipSync(compressed, { maxOutputLength: MAX_DISPLACED_ARCHIVE_UNCOMPRESSED_BYTES });
    const parsed = JSON.parse(raw.toString('utf-8')) as Partial<DisplacedCheckpointArchivePayload>;
    const isRecordArray = (value: unknown): value is Array<Record<string, unknown>> =>
      Array.isArray(value) && value.every((item) => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
    if (
      !parsed ||
      parsed.id !== meta.id ||
      parsed.checkpoint_id !== meta.checkpoint_id ||
      parsed.ecosystem_face !== meta.ecosystem_face ||
      parsed.archived_at !== meta.created_at ||
      parsed.actor_email !== meta.actor_email ||
      !parsed.conflict_report || typeof parsed.conflict_report !== 'object' || Array.isArray(parsed.conflict_report) ||
      !isRecordArray(parsed.displaced_descendants) ||
      !isRecordArray(parsed.preserved_ucre_records) ||
      !parsed.preserved_creation_overrides || typeof parsed.preserved_creation_overrides !== 'object' || Array.isArray(parsed.preserved_creation_overrides) ||
      !isRecordArray(parsed.preserved_recoin_wallets)
    ) {
      throw new Error('Displaced-checkpoint archive payload failed schema or identity validation.');
    }
    if (
      parsed.displaced_descendants.length !== meta.displaced_descendants_count ||
      parsed.preserved_ucre_records.length !== meta.preserved_ucre_count ||
      Object.keys(parsed.preserved_creation_overrides).length !== meta.preserved_override_count ||
      (meta.preserved_wallet_count !== undefined && parsed.preserved_recoin_wallets.length !== meta.preserved_wallet_count)
    ) {
      throw new Error('Displaced-checkpoint archive payload counts do not match its manifest.');
    }
    return { ok: true, meta, payload: parsed as DisplacedCheckpointArchivePayload };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify displaced-checkpoint archive.',
    };
  }
}

export interface DisplacedCheckpointArchiveInventoryItem {
  id: string;
  status: 'verified' | 'orphan_archive' | 'orphan_manifest' | 'invalid';
  meta?: DisplacedCheckpointArchiveMeta;
  error?: string;
}

/**
 * Inventories both sides of every displaced-checkpoint archive pair.
 * It never repairs, renames, or deletes files. A bounded result explicitly
 * reports incompleteness rather than silently omitting older entries.
 */
export function listDisplacedCheckpointArchiveInventory(
  displacedDir: string,
  maxItems = 5000
): { items: DisplacedCheckpointArchiveInventoryItem[]; complete: boolean; error?: string } {
  try {
    if (!fs.existsSync(displacedDir)) return { items: [], complete: true };
    const names = fs.readdirSync(displacedDir);
    const ids = new Set<string>();
    for (const name of names) {
      const archiveMatch = name.match(/^(dcp_[A-Za-z0-9_-]{1,128})\.json\.gz$/);
      const manifestMatch = name.match(/^(dcp_[A-Za-z0-9_-]{1,128})\.manifest\.json$/);
      if (archiveMatch) ids.add(archiveMatch[1]);
      if (manifestMatch) ids.add(manifestMatch[1]);
    }
    const orderedIds = [...ids].sort();
    const complete = orderedIds.length <= maxItems;
    const selectedIds = orderedIds.slice(0, Math.max(0, maxItems));
    const items: DisplacedCheckpointArchiveInventoryItem[] = [];
    for (const id of selectedIds) {
      const archiveFilename = `${id}.json.gz`;
      const manifestFilename = `${id}.manifest.json`;
      const hasArchive = names.includes(archiveFilename);
      const hasManifest = names.includes(manifestFilename);
      if (hasArchive && !hasManifest) {
        items.push({ id, status: 'orphan_archive', error: 'Archive exists without its manifest.' });
        continue;
      }
      if (!hasArchive && hasManifest) {
        items.push({ id, status: 'orphan_manifest', error: 'Manifest exists without its archive.' });
        continue;
      }
      const result = readDisplacedCheckpointArchive(displacedDir, id);
      if (result.ok && result.meta) {
        items.push({ id, status: 'verified', meta: result.meta });
      } else {
        items.push({ id, status: 'invalid', error: result.error || 'Archive pair failed verification.' });
      }
    }
    return {
      items,
      complete,
      error: complete ? undefined : `Inventory capped at ${maxItems} items; ${orderedIds.length - selectedIds.length} additional archive IDs remain unreported.`,
    };
  } catch (err) {
    return {
      items: [],
      complete: false,
      error: err instanceof Error ? err.message : 'Unable to enumerate displaced checkpoint archives.',
    };
  }
}
