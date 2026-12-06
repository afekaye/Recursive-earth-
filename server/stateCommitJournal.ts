import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFile } from './backupManager.ts';

type WriteFile = (filePath: string, content: string | Buffer) => void;

interface JournalFileImage {
  existed: boolean;
  contentBase64: string | null;
}

interface StateCommitJournal {
  schema_version: 1;
  transaction_id: string;
  target_sha256: string;
  write_last_good: boolean;
  previous_primary: JournalFileImage;
  previous_last_good: JournalFileImage;
}

function digest(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function capture(filePath: string): JournalFileImage {
  if (!fs.existsSync(filePath)) return { existed: false, contentBase64: null };
  return {
    existed: true,
    contentBase64: fs.readFileSync(filePath).toString('base64'),
  };
}

function restore(filePath: string, image: JournalFileImage, write: WriteFile): void {
  if (!image.existed) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return;
  }
  if (typeof image.contentBase64 !== 'string') {
    throw new Error('State commit journal contains an invalid previous file image.');
  }
  write(filePath, Buffer.from(image.contentBase64, 'base64'));
}

function safeUnlink(filePath: string): void {
  try { fs.unlinkSync(filePath); }
  catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}

function readJournal(journalPath: string): StateCommitJournal {
  const parsed: unknown = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as StateCommitJournal).schema_version !== 1 ||
    typeof (parsed as StateCommitJournal).transaction_id !== 'string' ||
    typeof (parsed as StateCommitJournal).target_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test((parsed as StateCommitJournal).target_sha256) ||
    typeof (parsed as StateCommitJournal).write_last_good !== 'boolean'
  ) {
    throw new Error('State commit journal is invalid; startup is blocked to protect persisted data.');
  }
  const journal = parsed as StateCommitJournal;
  for (const image of [journal.previous_primary, journal.previous_last_good]) {
    if (
      !image ||
      typeof image.existed !== 'boolean' ||
      (image.existed && typeof image.contentBase64 !== 'string') ||
      (!image.existed && image.contentBase64 !== null)
    ) {
      throw new Error('State commit journal file image is invalid; startup is blocked.');
    }
  }
  return journal;
}

/**
 * Commits the primary state and last-good mirror as one recoverable operation.
 * A durable journal is written before either state file changes. If a write is
 * interrupted, startup restores the previous byte-for-byte images unless both
 * target files prove that the new generation was fully committed.
 */
export function commitStateFiles(
  primaryPath: string,
  lastGoodPath: string,
  content: string,
  write: WriteFile = atomicWriteFile
): void {
  const journalPath = `${primaryPath}.commit-journal`;
  const journal: StateCommitJournal = {
    schema_version: 1,
    transaction_id: crypto.randomUUID(),
    target_sha256: digest(content),
    write_last_good: true,
    previous_primary: capture(primaryPath),
    previous_last_good: capture(lastGoodPath),
  };

  write(journalPath, JSON.stringify(journal));
  try {
    write(primaryPath, content);
    write(lastGoodPath, content);
  } catch (error) {
    try {
      restore(primaryPath, journal.previous_primary, write);
      restore(lastGoodPath, journal.previous_last_good, write);
      fs.unlinkSync(journalPath);
    } catch (recoveryError) {
      throw new Error(
        `State commit failed and rollback is incomplete; startup recovery is required. Original error: ${error instanceof Error ? error.message : String(error)}. Recovery error: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`
      );
    }
    throw error;
  }

  // A stale journal is safe: startup verifies both target hashes before cleanup.
  try {
    fs.unlinkSync(journalPath);
  } catch {
    // Leave the journal for deterministic startup reconciliation.
  }
}

/** Reconcile an interrupted two-file commit before loading application state. */
export function recoverStateCommit(primaryPath: string, lastGoodPath: string): 'none' | 'committed' | 'rolled_back' {
  const journalPath = `${primaryPath}.commit-journal`;
  if (!fs.existsSync(journalPath)) return 'none';

  let journal: StateCommitJournal;
  try { journal = readJournal(journalPath); }
  catch (error) {
    // Another local process may have completed recovery after our existence check.
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return 'none';
    throw error;
  }
  const primaryMatches =
    fs.existsSync(primaryPath) && digest(fs.readFileSync(primaryPath)) === journal.target_sha256;
  const lastGoodMatches =
    !journal.write_last_good ||
    (fs.existsSync(lastGoodPath) && digest(fs.readFileSync(lastGoodPath)) === journal.target_sha256);

  if (primaryMatches && lastGoodMatches) {
    safeUnlink(journalPath);
    return 'committed';
  }

  // Do not load a mixed generation. Restore both exact pre-transaction images.
  restore(primaryPath, journal.previous_primary, atomicWriteFile);
  restore(lastGoodPath, journal.previous_last_good, atomicWriteFile);
  safeUnlink(journalPath);
  return 'rolled_back';
}
