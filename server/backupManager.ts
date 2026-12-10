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
const MAX_MANUAL_BACKUPS = 50;
const MAX_PREOP_BACKUPS = 80;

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

    // Best-effort directory entry flush where supported by host OS/filesystem
    try {
      const dirFd = fs.openSync(dir, 'r');
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is unsupported on some platforms/containers
    }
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

function pruneBackups(backupDir: string): void {
  const manifests = listBackupManifests(backupDir);
  const manuals = manifests.filter((m) => m.trigger === 'manual_owner');
  const preOps = manifests.filter((m) => m.trigger !== 'manual_owner');

  const removeManifest = (m: BackupManifest) => {
    try {
      const archivePath = path.join(backupDir, m.archive_filename);
      const manifestPath = path.join(backupDir, `${m.id}.manifest.json`);
      if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
    } catch {
      // Retention cleanup is best-effort
    }
  };

  if (manuals.length > MAX_MANUAL_BACKUPS) {
    for (const stale of manuals.slice(MAX_MANUAL_BACKUPS)) {
      removeManifest(stale);
    }
  }
  if (preOps.length > MAX_PREOP_BACKUPS) {
    for (const stale of preOps.slice(MAX_PREOP_BACKUPS)) {
      removeManifest(stale);
    }
  }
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

  atomicWriteFile(path.join(backupDir, archiveFilename), gzBuf);
  atomicWriteFile(path.join(backupDir, `${id}.manifest.json`), JSON.stringify(manifest, null, 2));
  pruneBackups(backupDir);
  return manifest;
}

export function listBackupManifests(backupDir: string): BackupManifest[] {
  if (!fs.existsSync(backupDir)) return [];
  const entries = fs.readdirSync(backupDir);
  const manifests: BackupManifest[] = [];

  for (const name of entries) {
    if (!name.endsWith('.manifest.json')) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(backupDir, name), 'utf-8')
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
  backupDir: string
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

  const manifestPath = path.join(backupDir, `${backupId}.manifest.json`);
  try {
    if (!fs.existsSync(manifestPath)) {
      throw new Error('Manifest sidecar file does not exist.');
    }
    const parsedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as BackupManifest;
    if (
      !parsedManifest ||
      parsedManifest.id !== backupId ||
      !parsedManifest.archive_filename ||
      !parsedManifest.archive_sha256 ||
      !parsedManifest.state_sha256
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
    if (safeArchiveName !== manifest.archive_filename || !fs.existsSync(archivePath)) {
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

      gzBuf = fs.readFileSync(archivePath);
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

  if (manifest && fs.existsSync(manifestPath)) {
    try {
      const updatedManifest: BackupManifest = {
        ...manifest,
        last_verified_at: verifiedAt,
        last_verification: report,
      };
      atomicWriteFile(manifestPath, JSON.stringify(updatedManifest, null, 2));
    } catch {
      // Do not fail report return if manifest metadata update cannot persist
    }
  }

  return report;
}

export function readVerifiedBackupState<T>(
  backupId: string,
  backupDir: string,
  validateState: (obj: unknown) => obj is T
): { state: T; report: BackupVerificationReport } | null {
  const report = verifyBackupRestorability(backupId, backupDir);
  if (!report.valid_and_recoverable) return null;
  const manifestPath = path.join(backupDir, `${backupId}.manifest.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as BackupManifest;
  const rawBuf = zlib.gunzipSync(fs.readFileSync(path.join(backupDir, manifest.archive_filename)));
  const parsed = JSON.parse(rawBuf.toString('utf-8')) as unknown;
  if (!validateState(parsed)) return null;
  return { state: parsed, report };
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

const MAX_AUDIT_ARCHIVE_INDEX_BYTES = 16 * 1024 * 1024;
const MAX_AUDIT_ARCHIVE_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_AUDIT_ARCHIVE_CHUNKS_FOR_DEDUP = 5000;

function readAuditArchiveFileNoFollow(
  archiveDir: string,
  filename: string,
  maxBytes: number
): Buffer {
  if (!filename || filename !== path.basename(filename) || filename.includes('\\\\') || filename.includes('..')) {
    throw new Error('Rejected unsafe audit archive filename.');
  }
  const realDir = fs.realpathSync(archiveDir);
  const target = path.resolve(realDir, filename);
  const relative = path.relative(realDir, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Audit archive file escaped its archive directory.');
  }
  const before = fs.lstatSync(target);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error('Audit archive entry is not a regular non-symlink file.');
  }
  if (before.size > maxBytes) throw new Error('Audit archive file exceeds the configured read-size limit.');
  const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(target, fs.constants.O_RDONLY | noFollow);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error('Audit archive file changed while it was being opened.');
    }
    if (opened.size > maxBytes) throw new Error('Audit archive file exceeds the configured read-size limit.');
    const content = fs.readFileSync(fd);
    if (content.length > maxBytes) throw new Error('Audit archive file grew beyond the configured read-size limit.');
    return content;
  } finally {
    fs.closeSync(fd);
  }
}

function validateAuditArchiveChunkMeta(value: unknown): AuditArchiveChunkMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Audit archive chunk metadata is not an object.');
  }
  const meta = value as Partial<AuditArchiveChunkMeta>;
  if (
    typeof meta.chunk_id !== 'string' ||
    !/^audit_chunk_[A-Za-z0-9_-]{1,128}$/.test(meta.chunk_id) ||
    meta.filename !== `${meta.chunk_id}.json` ||
    typeof meta.created_at !== 'string' ||
    !Number.isFinite(Date.parse(meta.created_at)) ||
    !Number.isSafeInteger(meta.entry_count) ||
    (meta.entry_count ?? -1) < 0 ||
    typeof meta.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(meta.sha256) ||
    typeof meta.oldest_created_at !== 'string' ||
    !Number.isFinite(Date.parse(meta.oldest_created_at)) ||
    typeof meta.newest_created_at !== 'string' ||
    !Number.isFinite(Date.parse(meta.newest_created_at))
  ) {
    throw new Error('Audit archive chunk metadata failed strict schema validation.');
  }
  return meta as AuditArchiveChunkMeta;
}

function readVerifiedAuditArchiveChunk(
  auditArchiveDir: string,
  rawMeta: unknown
): AuditLogEntry[] {
  const meta = validateAuditArchiveChunkMeta(rawMeta);
  const raw = readAuditArchiveFileNoFollow(auditArchiveDir, meta.filename, MAX_AUDIT_ARCHIVE_CHUNK_BYTES);
  if (sha256Hex(raw) !== meta.sha256) {
    throw new Error(`SHA-256 verification failed for audit archive chunk ${meta.filename}.`);
  }
  const parsed = JSON.parse(raw.toString('utf-8')) as Partial<AuditArchiveChunkPayload>;
  if (
    !parsed ||
    parsed.chunk_id !== meta.chunk_id ||
    parsed.created_at !== meta.created_at ||
    parsed.entry_count !== meta.entry_count ||
    !Array.isArray(parsed.entries) ||
    parsed.entries.length !== meta.entry_count ||
    !parsed.entries.every((entry) =>
      Boolean(
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof (entry as AuditLogEntry).id === 'string' &&
        (entry as AuditLogEntry).id.length > 0 &&
        typeof (entry as AuditLogEntry).created_at === 'string' &&
        (entry as AuditLogEntry).created_at.length > 0
      )
    )
  ) {
    throw new Error(`Audit archive chunk ${meta.filename} failed payload identity or count validation.`);
  }
  const timestamps = (parsed.entries as AuditLogEntry[])
    .map((entry) => entry.created_at)
    .filter((timestamp) => typeof timestamp === 'string' && timestamp.length > 0)
    .sort();
  if (
    (timestamps[0] || meta.created_at) !== meta.oldest_created_at ||
    (timestamps[timestamps.length - 1] || meta.created_at) !== meta.newest_created_at
  ) {
    throw new Error(`Audit archive chunk ${meta.filename} timestamp bounds do not match its manifest.`);
  }
  return parsed.entries as AuditLogEntry[];
}

function readAuditArchiveIndex(indexPath: string): AuditArchiveIndex | null {
  if (!fs.existsSync(indexPath)) return null;
  const raw = readAuditArchiveFileNoFollow(
    path.dirname(indexPath),
    path.basename(indexPath),
    MAX_AUDIT_ARCHIVE_INDEX_BYTES
  );
  const parsed = JSON.parse(raw.toString('utf-8')) as Partial<AuditArchiveIndex>;
  if (
    !parsed ||
    parsed.format !== AUDIT_ARCHIVE_FORMAT ||
    typeof parsed.updated_at !== 'string' ||
    !Number.isFinite(Date.parse(parsed.updated_at)) ||
    !Number.isSafeInteger(parsed.total_archived_entries) ||
    (parsed.total_archived_entries ?? -1) < 0 ||
    !Array.isArray(parsed.chunks)
  ) {
    throw new Error('Audit archive index failed strict structural validation.');
  }
  const chunks: AuditArchiveChunkMeta[] = [];
  const chunkIds = new Set<string>();
  const filenames = new Set<string>();
  let calculatedTotal = 0;
  for (const rawMeta of parsed.chunks) {
    const meta = validateAuditArchiveChunkMeta(rawMeta);
    if (chunkIds.has(meta.chunk_id) || filenames.has(meta.filename)) {
      throw new Error('Audit archive index contains duplicate chunk identifiers or filenames.');
    }
    chunkIds.add(meta.chunk_id);
    filenames.add(meta.filename);
    calculatedTotal += meta.entry_count;
    if (!Number.isSafeInteger(calculatedTotal)) {
      throw new Error('Audit archive index entry total exceeds the safe integer range.');
    }
    chunks.push(meta);
  }
  if (calculatedTotal !== parsed.total_archived_entries) {
    throw new Error('Audit archive index total does not match the sum of its chunk entry counts.');
  }
  return {
    format: AUDIT_ARCHIVE_FORMAT,
    updated_at: parsed.updated_at,
    total_archived_entries: parsed.total_archived_entries,
    chunks,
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

  let lockFd: number | null = null;
  let lockStat: fs.Stats | null = null;
  const lockPath = path.join(auditArchiveDir, '.audit-index.lock');
  const lockOwner = JSON.stringify({
    pid: process.pid,
    started_at: new Date().toISOString(),
    token: crypto.randomUUID(),
  });
  try {
    fs.mkdirSync(auditArchiveDir, { recursive: true });
    try {
      lockFd = fs.openSync(lockPath, 'wx', 0o600);
      lockStat = fs.fstatSync(lockFd);
      fs.writeFileSync(lockFd, lockOwner);
    } catch (lockError) {
      if ((lockError as NodeJS.ErrnoException)?.code === 'EEXIST') {
        throw new Error('Another audit archive writer holds the index lock; this batch was not archived and active audit entries must be retained for retry.');
      }
      throw lockError;
    }
    const indexPath = path.join(auditArchiveDir, 'audit-index.json');
    const existingIndex = readAuditArchiveIndex(indexPath);
    const chunks = existingIndex ? [...existingIndex.chunks] : [];

    // Deduplicate against every indexed chunk, not only a recent window. Scan
    // one verified chunk at a time and retain only incoming/matched IDs in memory.
    // If any chunk cannot be verified, fail closed so active audit entries remain.
    if (chunks.length > MAX_AUDIT_ARCHIVE_CHUNKS_FOR_DEDUP) {
      throw new Error(
        `Audit archive has ${chunks.length} chunks; archive-wide deduplication is paused above the ${MAX_AUDIT_ARCHIVE_CHUNKS_FOR_DEDUP}-chunk work limit.`
      );
    }
    const incomingIds = new Set(
      overflowEntries
        .filter((entry) => entry && typeof entry.id === 'string' && entry.id.length > 0)
        .map((entry) => entry.id)
    );
    const archivedIds = new Set<string>();
    for (const meta of chunks) {
      const archivedEntries = readVerifiedAuditArchiveChunk(auditArchiveDir, meta);
      for (const archived of archivedEntries) {
        if (incomingIds.has(archived.id)) archivedIds.add(archived.id);
      }
    }

    const dedupedBatch: AuditLogEntry[] = [];
    const batchIds = new Set<string>();
    for (const entry of overflowEntries) {
      if (!entry || typeof entry.id !== 'string' || !entry.id || archivedIds.has(entry.id) || batchIds.has(entry.id)) continue;
      batchIds.add(entry.id);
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
  } finally {
    if (lockFd !== null) {
      try {
        fs.closeSync(lockFd);
      } catch {
        // Best-effort close; lock cleanup still checks inode identity.
      }
      try {
        const current = fs.lstatSync(lockPath);
        if (
          lockStat &&
          current.isFile() &&
          !current.isSymbolicLink() &&
          current.dev === lockStat.dev &&
          current.ino === lockStat.ino
        ) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Preserve an uncertain lock rather than deleting a replacement lock.
      }
    }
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
      try {
        const verifiedEntries = readVerifiedAuditArchiveChunk(auditArchiveDir, meta);
        for (const item of verifiedEntries) {
          entries.push(item);
          if (entries.length >= limit) break;
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Unable to verify audit archive chunk ${meta.filename}.`);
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
    const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
    const archiveSha = sha256Hex(gzBuf);

    const archivePath = path.join(displacedDir, archiveFilename);
    atomicWriteFile(archivePath, gzBuf);

    // Read-back verification before declaring success
    if (hashFileSha256Sync(archivePath) !== archiveSha) {
      throw new Error('Displaced checkpoint archive SHA-256 verification failed after write.');
    }
    const verifyParsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(archivePath)).toString('utf-8')) as {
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
      archive_sha256: archiveSha,
    };
    atomicWriteFile(path.join(displacedDir, manifestFilename), JSON.stringify(meta, null, 2));
    return { ok: true, meta };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to archive displaced checkpoint records.',
    };
  }
}

