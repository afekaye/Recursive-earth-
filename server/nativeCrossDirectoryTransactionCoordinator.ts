import crypto from 'node:crypto';
import { requireNativeMountIdentityV4 } from './receiptArchive/nativeCapability.ts';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
} from './receiptArchive/nativeCapability.ts';

const JOURNAL_NAME = '.re-cross-dir-journal.json';
const RECEIPT_PREFIX = '.re-cross-dir-receipt-';
const STAGE_PREFIX = '.re-cross-dir-stage-';
const TOMBSTONE_PREFIX = '.re-tombstone-cross-dir-';
const MAX_JOURNAL_BYTES = 128 * 1024;
// The current native file capability bounds one read call at 16 MiB.
const MAX_FILE_BYTES = 16 * 1024 * 1024 - 1;
const MAX_OPERATIONS = 64;
const MAX_PARTICIPANTS = 16;
const MAX_RECEIPTS = 4096;

export type CrossDirectoryTransactionPhase =
  | 'after_stages_synced'
  | 'after_intent_durable'
  | 'after_tombstone_move_returned'
  | 'after_participant_sync'
  | 'after_target_published_before_participant_sync'
  | 'after_receipt_durable_before_journal_unlink'
  | 'after_journal_unlinked_before_root_sync'
  | 'after_root_sync';

export interface CrossDirectoryWrite {
  stageParticipant: string;
  targetParticipant: string;
  targetName: string;
  bytes: Buffer;
  /** null means create-only; otherwise this exact v3 file identity must be displaced. */
  expectedPredecessor: NativeReceiptEntryMetadata | null;
}

interface ParticipantIdentity {
  identity_version: 4;
  type: 'directory';
  dev64: string;
  ino64: string;
  mnt_id_unique: string;
  mode: number;
}

interface ExactFileIdentity {
  identity_version: 3;
  type: 'file';
  dev64: string;
  ino64: string;
  size64: string;
  mode: number;
  mtime_sec64: string;
  mtime_nsec: number;
  ctime_sec64: string;
  ctime_nsec: number;
}

interface ParticipantRecord {
  name: string;
  identity: ParticipantIdentity;
}

interface OperationRecord {
  stage_participant: string;
  target_participant: string;
  target_name: string;
  stage_name: string;
  tombstone_name: string;
  sha256: string;
  byte_length: number;
  expected_predecessor: ExactFileIdentity | null;
  expected_predecessor_sha256: string | null;
}

interface JournalBody {
  format_version: 2;
  /** Trusted boot/mount-namespace epoch supplied by the service launcher; stable across process restarts, changes across reboot. */
  mount_epoch: string;
  /** Unique mount identity of the root journal authority itself. */
  root_mount_id_unique: string;
  generation: number;
  transaction_id: string;
  created_at: string;
  participants: ParticipantRecord[];
  operations: OperationRecord[];
}

interface Journal extends JournalBody {
  journal_sha256: string;
}

interface Receipt extends Journal {
  receipt_sha256: string;
}

export class NativeCrossDirectoryTransactionError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'CONFLICT' | 'CORRUPT' | 'UNCERTAIN' | 'LIMIT' = 'INVALID') {
    super(message);
    this.name = 'NativeCrossDirectoryTransactionError';
  }
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const input = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort()) output[key] = sorted(input[key]);
    return output;
  }
  return value;
}

function canonical(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(sorted(value)), 'utf8');
}

function decodeCanonical(bytes: Buffer): unknown {
  if (bytes.length > MAX_JOURNAL_BYTES) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory journal exceeds its byte limit', 'LIMIT');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); }
  catch { throw new NativeCrossDirectoryTransactionError('Cross-directory journal JSON is corrupt', 'CORRUPT'); }
  if (!canonical(parsed).equals(bytes)) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory journal is not canonical JSON', 'CORRUPT');
  }
  return parsed;
}

function component(name: string): void {
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,180}$/.test(name) ||
      name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new NativeCrossDirectoryTransactionError('Unsafe cross-directory component name');
  }
}

function assertTargetComponent(name: string): void {
  component(name);
  if (name === JOURNAL_NAME || name.startsWith(RECEIPT_PREFIX) ||
      name.startsWith(STAGE_PREFIX) || name.startsWith(TOMBSTONE_PREFIX)) {
    throw new NativeCrossDirectoryTransactionError('Target name collides with reserved transaction namespace', 'INVALID');
  }
}

function participantIdentity(entry: NativeReceiptEntryMetadata, directory: NativeReceiptDirectoryCapability): ParticipantIdentity {
  if (entry.identityVersion !== 3 || entry.type !== 'directory' ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      !Number.isInteger(entry.mode)) {
    throw new NativeCrossDirectoryTransactionError('Participant lacks exact native directory entry identity', 'CORRUPT');
  }
  let mountIdentity: ReturnType<typeof requireNativeMountIdentityV4>;
  try { mountIdentity = requireNativeMountIdentityV4(directory); }
  catch (error) {
    throw new NativeCrossDirectoryTransactionError(`Participant lacks required STATX_MNT_ID_UNIQUE ABI v4 identity: ${String(error)}`, 'UNCERTAIN');
  }
  return { identity_version: 4, type: 'directory',
    dev64: entry.dev64.toString(), ino64: entry.ino64.toString(),
    mnt_id_unique: mountIdentity.mntIdUnique.toString(), mode: entry.mode };
}

function sameParticipant(actual: NativeReceiptEntryMetadata, expected: ParticipantIdentity): boolean {
  return actual.identityVersion === 3 && actual.type === 'directory' &&
    actual.dev64 === BigInt(expected.dev64) && actual.ino64 === BigInt(expected.ino64) &&
    actual.mode === expected.mode;
}

function exactFileIdentity(entry: NativeReceiptEntryMetadata): ExactFileIdentity {
  if (entry.identityVersion !== 3 || entry.type !== 'file' ||
      typeof entry.dev64 !== 'bigint' || typeof entry.ino64 !== 'bigint' ||
      typeof entry.size64 !== 'bigint' || typeof entry.mtimeSec64 !== 'bigint' ||
      typeof entry.ctimeSec64 !== 'bigint' || entry.dev64 < 0n || entry.ino64 < 0n ||
      entry.size64 < 0n || !Number.isInteger(entry.mode) ||
      !Number.isInteger(entry.mtimeNsec) || entry.mtimeNsec < 0 || entry.mtimeNsec >= 1_000_000_000 ||
      !Number.isInteger(entry.ctimeNsec) || entry.ctimeNsec < 0 || entry.ctimeNsec >= 1_000_000_000) {
    throw new NativeCrossDirectoryTransactionError('Expected predecessor must be an exact native file identity v3', 'INVALID');
  }
  return { identity_version: 3, type: 'file', dev64: entry.dev64.toString(),
    ino64: entry.ino64.toString(), size64: entry.size64.toString(), mode: entry.mode,
    mtime_sec64: entry.mtimeSec64.toString(), mtime_nsec: entry.mtimeNsec,
    ctime_sec64: entry.ctimeSec64.toString(), ctime_nsec: entry.ctimeNsec };
}

function validExactFileIdentity(value: unknown): value is ExactFileIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<ExactFileIdentity>;
  if (Object.keys(value as Record<string, unknown>).sort().join('|') !==
      'ctime_nsec|ctime_sec64|dev64|identity_version|ino64|mode|mtime_nsec|mtime_sec64|size64|type') return false;
  const unsigned = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v);
  const signed = (v: unknown) => typeof v === 'string' && /^(0|-?[1-9][0-9]*)$/.test(v);
  return item.identity_version === 3 && item.type === 'file' &&
    unsigned(item.dev64) && unsigned(item.ino64) && unsigned(item.size64) &&
    signed(item.mtime_sec64) && signed(item.ctime_sec64) &&
    Number.isInteger(item.mode) && Number.isInteger(item.mtime_nsec) &&
    (item.mtime_nsec as number) >= 0 && (item.mtime_nsec as number) < 1_000_000_000 &&
    Number.isInteger(item.ctime_nsec) && (item.ctime_nsec as number) >= 0 &&
    (item.ctime_nsec as number) < 1_000_000_000;
}

function sameFileIdentity(actual: NativeReceiptEntryMetadata, expected: ExactFileIdentity, afterRename: boolean): boolean {
  const ctime = actual.ctimeSec64 * 1_000_000_000n + BigInt(actual.ctimeNsec);
  const expectedCtime = BigInt(expected.ctime_sec64) * 1_000_000_000n + BigInt(expected.ctime_nsec);
  return actual.identityVersion === 3 && actual.type === 'file' &&
    actual.dev64 === BigInt(expected.dev64) && actual.ino64 === BigInt(expected.ino64) &&
    actual.size64 === BigInt(expected.size64) && actual.mode === expected.mode &&
    actual.mtimeSec64 === BigInt(expected.mtime_sec64) && actual.mtimeNsec === expected.mtime_nsec &&
    (afterRename ? ctime >= expectedCtime : ctime === expectedCtime);
}

function entry(directory: NativeReceiptDirectoryCapability, name: string): NativeReceiptEntryMetadata | null {
  return directory.listEntries().find(item => item.name === name) ?? null;
}

function readFile(directory: NativeReceiptDirectoryCapability, name: string, maxBytes: number,
                 expected?: ExactFileIdentity, afterRename = false): Buffer | null {
  const metadata = entry(directory, name);
  if (!metadata) return null;
  if (metadata.type !== 'file') {
    throw new NativeCrossDirectoryTransactionError(`Expected regular file at ${name}`, 'CORRUPT');
  }
  if (expected && !sameFileIdentity(metadata, expected, afterRename)) {
    throw new NativeCrossDirectoryTransactionError(`File identity changed while reading ${name}`, 'UNCERTAIN');
  }
  const pinned = directory.openRead(name);
  try {
    directory.assertEntryIdentity(name, pinned);
    pinned.assertIdentity(metadata);
    const bytes = pinned.read(maxBytes + 1);
    if (bytes.length > maxBytes) {
      throw new NativeCrossDirectoryTransactionError(`File ${name} exceeds its read budget`, 'LIMIT');
    }
    pinned.assertUnchanged();
    directory.assertEntryIdentity(name, pinned);
    return bytes;
  } finally { pinned.close(); }
}

function writeAndPublish(directory: NativeReceiptDirectoryCapability, stageName: string,
                         destinationName: string, bytes: Buffer): void {
  const staged = directory.createExclusive(stageName, 0o600);
  try {
    const written = staged.write(bytes);
    if (written !== bytes.length) throw new NativeCrossDirectoryTransactionError('Short write while staging root journal or receipt', 'UNCERTAIN');
    staged.sync();
  }
  finally { staged.close(); }
  directory.sync();
  directory.publish(stageName, destinationName, true);
  directory.sync();
}

function validateJournal(value: unknown): Journal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory journal root is malformed', 'CORRUPT');
  }
  const item = value as Record<string, unknown>;
  const fields = ['format_version', 'generation', 'transaction_id', 'created_at', 'participants', 'operations', 'journal_sha256'];
  if (Object.keys(item).sort().join('|') !== fields.concat('mount_epoch', 'root_mount_id_unique').sort().join('|') ||
      item.format_version !== 2 || typeof item.mount_epoch !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(item.mount_epoch) ||
      typeof item.root_mount_id_unique !== 'string' || !/^(0|[1-9][0-9]*)$/.test(item.root_mount_id_unique) ||
      !Number.isSafeInteger(item.generation) || (item.generation as number) < 1 ||
      typeof item.transaction_id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(item.transaction_id) || typeof item.created_at !== 'string' ||
      !Array.isArray(item.participants) || !Array.isArray(item.operations) ||
      item.participants.length < 1 || item.participants.length > MAX_PARTICIPANTS ||
      item.operations.length < 1 || item.operations.length > MAX_OPERATIONS ||
      typeof item.journal_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.journal_sha256)) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory journal schema mismatch', 'CORRUPT');
  }
  const participants: ParticipantRecord[] = [];
  const participantNames = new Set<string>();
  for (const raw of item.participants) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new NativeCrossDirectoryTransactionError('Cross-directory participant record is malformed', 'CORRUPT');
    }
    const p = raw as Record<string, unknown>;
    if (Object.keys(p).sort().join('|') !== 'identity|name' || typeof p.name !== 'string' ||
        !p.identity || typeof p.identity !== 'object' || Array.isArray(p.identity)) {
      throw new NativeCrossDirectoryTransactionError('Cross-directory participant schema mismatch', 'CORRUPT');
    }
    component(p.name);
    const id = p.identity as Record<string, unknown>;
    if (Object.keys(id).sort().join('|') !== 'dev64|identity_version|ino64|mnt_id_unique|mode|type' ||
        id.identity_version !== 4 || id.type !== 'directory' ||
        typeof id.dev64 !== 'string' || !/^(0|[1-9][0-9]*)$/.test(id.dev64) ||
        typeof id.ino64 !== 'string' || !/^(0|[1-9][0-9]*)$/.test(id.ino64) ||
        typeof id.mnt_id_unique !== 'string' || !/^(0|[1-9][0-9]*)$/.test(id.mnt_id_unique) ||
        !Number.isInteger(id.mode) || (id.mode as number) < 0) {
      throw new NativeCrossDirectoryTransactionError('Cross-directory participant identity is invalid', 'CORRUPT');
    }
    if (participantNames.has(p.name)) throw new NativeCrossDirectoryTransactionError('Duplicate participant', 'CORRUPT');
    participantNames.add(p.name);
    participants.push({ name: p.name, identity: id as unknown as ParticipantIdentity });
  }
  if (participants.map(p => p.name).join('|') !== [...participantNames].sort().join('|')) {
    throw new NativeCrossDirectoryTransactionError('Participant identities are not canonically ordered', 'CORRUPT');
  }
  const operations: OperationRecord[] = [];
  const targets = new Set<string>();
  for (const raw of item.operations) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new NativeCrossDirectoryTransactionError('Cross-directory operation is malformed', 'CORRUPT');
    }
    const op = raw as Record<string, unknown>;
    const opFields = ['stage_participant', 'target_participant', 'target_name', 'stage_name',
      'tombstone_name', 'sha256', 'byte_length', 'expected_predecessor', 'expected_predecessor_sha256'];
    if (Object.keys(op).sort().join('|') !== opFields.sort().join('|') ||
        typeof op.stage_participant !== 'string' || typeof op.target_participant !== 'string' ||
        typeof op.target_name !== 'string' || typeof op.stage_name !== 'string' ||
        typeof op.tombstone_name !== 'string' || typeof op.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(op.sha256) || !Number.isSafeInteger(op.byte_length) ||
        (op.byte_length as number) < 0 || (op.byte_length as number) > MAX_FILE_BYTES ||
        !participantNames.has(op.stage_participant) || !participantNames.has(op.target_participant) ||
        (op.expected_predecessor !== null && !validExactFileIdentity(op.expected_predecessor)) ||
        (op.expected_predecessor_sha256 !== null &&
          (typeof op.expected_predecessor_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(op.expected_predecessor_sha256))) ||
        ((op.expected_predecessor === null) !== (op.expected_predecessor_sha256 === null))) {
      throw new NativeCrossDirectoryTransactionError('Cross-directory operation schema mismatch', 'CORRUPT');
    }
    assertTargetComponent(op.target_name); component(op.stage_name); component(op.tombstone_name);
    const stageIdentity = participants.find(p => p.name === op.stage_participant)!.identity;
    const targetIdentity = participants.find(p => p.name === op.target_participant)!.identity;
    if (stageIdentity.dev64 !== targetIdentity.dev64 || stageIdentity.mnt_id_unique !== targetIdentity.mnt_id_unique) {
      throw new NativeCrossDirectoryTransactionError('Stage and target participants are on different devices or unique mounts; cross-mount rename is forbidden', 'CORRUPT');
    }
    const targetKey = op.target_participant + '/' + op.target_name;
    if (targets.has(targetKey)) throw new NativeCrossDirectoryTransactionError('Duplicate transaction target', 'CORRUPT');
    targets.add(targetKey);
    operations.push(op as unknown as OperationRecord);
  }
  const body: JournalBody = {
    format_version: 2, mount_epoch: item.mount_epoch as string,
    root_mount_id_unique: item.root_mount_id_unique as string,
    generation: item.generation as number,
    transaction_id: item.transaction_id, created_at: item.created_at,
    participants, operations,
  };
  if (sha256(canonical(body)) !== item.journal_sha256) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory journal digest mismatch', 'CORRUPT');
  }
  return { ...body, journal_sha256: item.journal_sha256 };
}

function validateReceipt(value: unknown): Receipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory completion receipt is malformed', 'CORRUPT');
  }
  const item = value as Record<string, unknown>;
  if (typeof item.receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.receipt_sha256)) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory completion receipt digest is malformed', 'CORRUPT');
  }
  const { receipt_sha256: receiptHash, ...journalPart } = item;
  const journal = validateJournal(journalPart);
  if (sha256(canonical(journal)) !== receiptHash) {
    throw new NativeCrossDirectoryTransactionError('Cross-directory completion receipt digest mismatch', 'CORRUPT');
  }
  return { ...journal, receipt_sha256: receiptHash };
}

export class NativeCrossDirectoryTransactionCoordinator {
  private locked = false;
  private readonly opened = new Map<string, NativeReceiptDirectoryCapability>();
  private readonly lockedParticipants = new Set<string>();
  private currentGeneration = 0;

  constructor(
    private readonly root: NativeReceiptDirectoryCapability,
    private readonly onPhase: ((phase: CrossDirectoryTransactionPhase, operationIndex?: number) => void) | undefined,
    private readonly mountEpoch: string,
  ) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(mountEpoch)) {
      throw new NativeCrossDirectoryTransactionError('A trusted boot/mount-namespace epoch is required for v4 recovery', 'INVALID');
    }
  }

  commit(writes: CrossDirectoryWrite[]): string {
    this.acquire();
    let durableIntent = false;
    try {
      this.recoverLocked();
      if (!Array.isArray(writes) || writes.length < 1 || writes.length > MAX_OPERATIONS) {
        throw new NativeCrossDirectoryTransactionError('Cross-directory operation count is invalid', 'LIMIT');
      }
      const transactionId = crypto.randomUUID();
      const names = [...new Set(writes.flatMap(w => [w.stageParticipant, w.targetParticipant]))].sort();
      if (names.length > MAX_PARTICIPANTS) {
        throw new NativeCrossDirectoryTransactionError('Cross-directory participant count limit exceeded', 'LIMIT');
      }
      for (const name of names) component(name);
      const participants: ParticipantRecord[] = names.map(name => {
        const metadata = entry(this.root, name);
        if (!metadata || metadata.type !== 'directory') {
          throw new NativeCrossDirectoryTransactionError(`Participant directory ${name} is absent or unsafe`, 'INVALID');
        }
        const directory = this.root.openChild(name);
        this.root.assertChildIdentity(name, directory);
        const identity = participantIdentity(metadata, directory);
        directory.assertPrivate();
        this.opened.set(name, directory);
        directory.lockExclusive();
        this.lockedParticipants.add(name);
        directory.assertLocked();
        return { name, identity };
      });
      const participantByName = new Map(participants.map(participant => [participant.name, participant.identity]));
      const operations: OperationRecord[] = [];
      const seenTargets = new Set<string>();
      for (let index = 0; index < writes.length; index += 1) {
        const write = writes[index];
        assertTargetComponent(write.targetName);
        if (!Buffer.isBuffer(write.bytes) || write.bytes.length > MAX_FILE_BYTES) {
          throw new NativeCrossDirectoryTransactionError('Cross-directory write bytes exceed their limit', 'LIMIT');
        }
        const targetKey = write.targetParticipant + '/' + write.targetName;
        if (seenTargets.has(targetKey)) throw new NativeCrossDirectoryTransactionError('Duplicate transaction target');
        seenTargets.add(targetKey);
        const targetDir = this.participant(write.targetParticipant);
        const current = entry(targetDir, write.targetName);
        let expectedPredecessorSha256: string | null = null;
        if (write.expectedPredecessor === null) {
          if (current) throw new NativeCrossDirectoryTransactionError('Create-only target already exists', 'CONFLICT');
        } else {
          const expected = exactFileIdentity(write.expectedPredecessor);
          if (!current || !sameFileIdentity(current, expected, false)) {
            throw new NativeCrossDirectoryTransactionError('Expected predecessor identity changed before intent', 'CONFLICT');
          }
          const predecessorBytes = readFile(targetDir, write.targetName, MAX_FILE_BYTES, expected);
          if (!predecessorBytes) {
            throw new NativeCrossDirectoryTransactionError('Expected predecessor disappeared before intent', 'CONFLICT');
          }
          expectedPredecessorSha256 = sha256(predecessorBytes);
        }
        const stageName = `${STAGE_PREFIX}${transactionId}-${index}`;
        const tombstoneName = `${TOMBSTONE_PREFIX}${transactionId}-${index}`;
        component(stageName); component(tombstoneName);
        const stageIdentity = participantByName.get(write.stageParticipant)!;
        const targetIdentity = participantByName.get(write.targetParticipant)!;
        if (stageIdentity.dev64 !== targetIdentity.dev64 || stageIdentity.mnt_id_unique !== targetIdentity.mnt_id_unique) {
          throw new NativeCrossDirectoryTransactionError('Stage and target participants are on different devices or unique mounts; cross-mount rename is forbidden', 'INVALID');
        }
        const sourceDir = this.participant(write.stageParticipant);
        const staged = sourceDir.createExclusive(stageName, 0o600);
        try {
          const written = staged.write(write.bytes);
          if (written !== write.bytes.length) throw new NativeCrossDirectoryTransactionError('Short write while staging participant payload', 'UNCERTAIN');
          staged.sync();
        }
        finally { staged.close(); }
        sourceDir.sync();
        operations.push({
          stage_participant: write.stageParticipant,
          target_participant: write.targetParticipant,
          target_name: write.targetName,
          stage_name: stageName,
          tombstone_name: tombstoneName,
          sha256: sha256(write.bytes),
          byte_length: write.bytes.length,
          expected_predecessor: write.expectedPredecessor ? exactFileIdentity(write.expectedPredecessor) : null,
          expected_predecessor_sha256: expectedPredecessorSha256,
        });
      }
      this.onPhase?.('after_stages_synced');
      const body: JournalBody = {
        format_version: 2, mount_epoch: this.mountEpoch,
        root_mount_id_unique: requireNativeMountIdentityV4(this.root).mntIdUnique.toString(),
        generation: this.currentGeneration + 1,
        transaction_id: transactionId, created_at: new Date().toISOString(),
        participants, operations,
      };
      const journal: Journal = { ...body, journal_sha256: sha256(canonical(body)) };
      const journalBytes = canonical(journal);
      if (journalBytes.length > MAX_JOURNAL_BYTES) {
        throw new NativeCrossDirectoryTransactionError('Cross-directory journal exceeds its size limit', 'LIMIT');
      }
      const journalStage = `${STAGE_PREFIX}${transactionId}-root-journal`;
      writeAndPublish(this.root, journalStage, JOURNAL_NAME, journalBytes);
      durableIntent = true;
      this.onPhase?.('after_intent_durable');
      this.applyJournal(journal);
      this.writeReceipt(journal);
      this.removeJournal();
      this.onPhase?.('after_journal_unlinked_before_root_sync');
      this.root.sync();
      this.currentGeneration = journal.generation;
      this.onPhase?.('after_root_sync');
      return transactionId;
    } finally {
      this.closeParticipants();
      if (this.locked) {
        try { this.root.unlock(); } finally { this.locked = false; }
      }
      // After a durable intent, all artifacts are deliberately preserved for next-start recovery.
      void durableIntent;
    }
  }

  recover(): void {
    this.acquire();
    try { this.recoverLocked(); }
    finally {
      this.closeParticipants();
      if (this.locked) {
        try { this.root.unlock(); } finally { this.locked = false; }
      }
    }
  }

  /** All readers of participating recovery state must use this exclusive root gate. */
  withConsistentRead<T>(read: () => T): T {
    this.acquire();
    try {
      this.recoverLocked();
      return read();
    } finally {
      this.closeParticipants();
      if (this.locked) {
        try { this.root.unlock(); } finally { this.locked = false; }
      }
    }
  }

  private acquire(): void {
    if (this.locked) throw new NativeCrossDirectoryTransactionError('Root transaction lock is already held');
    this.root.assertPrivate();
    this.root.lockExclusive();
    this.locked = true;
    try { this.root.assertLocked(); }
    catch (error) {
      try { this.root.unlock(); } finally { this.locked = false; }
      throw error;
    }
  }

  private participant(name: string): NativeReceiptDirectoryCapability {
    const directory = this.opened.get(name);
    if (!directory) throw new NativeCrossDirectoryTransactionError('Participant capability is unavailable', 'CORRUPT');
    return directory;
  }

  private openJournalParticipants(journal: Journal): void {
    if (journal.mount_epoch !== this.mountEpoch) {
      throw new NativeCrossDirectoryTransactionError('Journal mount epoch differs from the trusted current boot epoch; recovery is blocked and evidence is preserved', 'UNCERTAIN');
    }
    let currentRootMountIdentity: ReturnType<typeof requireNativeMountIdentityV4>;
    try { currentRootMountIdentity = requireNativeMountIdentityV4(this.root); }
    catch (error) {
      throw new NativeCrossDirectoryTransactionError(`Root journal authority lacks required mount identity v4: ${String(error)}`, 'UNCERTAIN');
    }
    if (currentRootMountIdentity.mntIdUnique.toString() !== journal.root_mount_id_unique) {
      throw new NativeCrossDirectoryTransactionError('Root journal authority mount identity changed; recovery evidence was preserved', 'UNCERTAIN');
    }
    for (const participant of journal.participants) {
      const metadata = entry(this.root, participant.name);
      if (!metadata || !sameParticipant(metadata, participant.identity)) {
        throw new NativeCrossDirectoryTransactionError(
          `Participant ${participant.name} identity changed; transaction evidence was preserved`, 'UNCERTAIN');
      }
      if (!this.opened.has(participant.name)) {
        const directory = this.root.openChild(participant.name);
        this.root.assertChildIdentity(participant.name, directory);
        directory.assertPrivate();
        let actualMountIdentity: ReturnType<typeof requireNativeMountIdentityV4>;
        try { actualMountIdentity = requireNativeMountIdentityV4(directory); }
        catch (error) {
          try { directory.close(); } catch { /* preserve fail-closed identity error */ }
          throw new NativeCrossDirectoryTransactionError(`Participant ${participant.name} lacks required mount identity v4: ${String(error)}`, 'UNCERTAIN');
        }
        if (actualMountIdentity.mntIdUnique.toString() !== participant.identity.mnt_id_unique) {
          try { directory.close(); } catch { /* preserve fail-closed identity error */ }
          throw new NativeCrossDirectoryTransactionError(`Participant ${participant.name} mount identity changed; recovery evidence was preserved`, 'UNCERTAIN');
        }
        this.opened.set(participant.name, directory);
        directory.lockExclusive();
        this.lockedParticipants.add(participant.name);
        directory.assertLocked();
      }
    }
  }

  private applyJournal(journal: Journal): void {
    for (let index = 0; index < journal.operations.length; index += 1) {
      this.applyOperation(journal.operations[index], index);
    }
    this.verifyCommittedTargets(journal);
  }

  private applyOperation(operation: OperationRecord, index: number): void {
    const source = this.participant(operation.stage_participant);
    const target = this.participant(operation.target_participant);
    let current = entry(target, operation.target_name);
    let tombstone = entry(target, operation.tombstone_name);
    if (current?.type === 'file') {
      const bytes = readFile(target, operation.target_name, MAX_FILE_BYTES);
      if (bytes && bytes.length === operation.byte_length && sha256(bytes) === operation.sha256) {
        if (operation.expected_predecessor) {
          const predecessorBytes = tombstone
            ? readFile(target, operation.tombstone_name, MAX_FILE_BYTES, operation.expected_predecessor, true)
            : null;
          if (!tombstone || !sameFileIdentity(tombstone, operation.expected_predecessor, true) ||
              !predecessorBytes || sha256(predecessorBytes) !== operation.expected_predecessor_sha256) {
            throw new NativeCrossDirectoryTransactionError('Published replacement lacks its pinned predecessor identity/digest', 'UNCERTAIN');
          }
        }
        if (!operation.expected_predecessor && tombstone) {
          throw new NativeCrossDirectoryTransactionError('Create-only operation unexpectedly has a tombstone', 'UNCERTAIN');
        }
        return;
      }
    }
    if (current) {
      if (!operation.expected_predecessor || tombstone ||
          !sameFileIdentity(current, operation.expected_predecessor, false)) {
        throw new NativeCrossDirectoryTransactionError('Target does not match the expected predecessor identity', 'CONFLICT');
      }
      const pinned = target.openRead(operation.target_name);
      try {
        target.assertEntryIdentity(operation.target_name, pinned);
        pinned.assertIdentity(current);
        const predecessorBytes = pinned.read(MAX_FILE_BYTES + 1);
        if (predecessorBytes.length > MAX_FILE_BYTES ||
            sha256(predecessorBytes) !== operation.expected_predecessor_sha256) {
          throw new NativeCrossDirectoryTransactionError('Expected predecessor content digest changed before CAS', 'CONFLICT');
        }
        pinned.assertUnchanged();
        target.assertEntryIdentity(operation.target_name, pinned);
        const moved = target.movePinnedToTombstone(operation.target_name, operation.tombstone_name, pinned);
        if (moved !== 'moved') {
          throw new NativeCrossDirectoryTransactionError(`Expected-predecessor CAS failed: ${moved}`, 'CONFLICT');
        }
      } finally { pinned.close(); }
      this.onPhase?.('after_tombstone_move_returned', index);
      target.sync();
      this.onPhase?.('after_participant_sync', index);
      current = entry(target, operation.target_name);
      tombstone = entry(target, operation.tombstone_name);
      if (current) throw new NativeCrossDirectoryTransactionError('Target name reappeared after predecessor displacement', 'UNCERTAIN');
    } else if (operation.expected_predecessor &&
               (!tombstone || !sameFileIdentity(tombstone, operation.expected_predecessor, true))) {
      throw new NativeCrossDirectoryTransactionError('Expected predecessor is absent without its pinned tombstone', 'UNCERTAIN');
    }
    if (operation.expected_predecessor && tombstone) {
      const predecessorBytes = readFile(target, operation.tombstone_name, MAX_FILE_BYTES,
                                         operation.expected_predecessor, true);
      if (!sameFileIdentity(tombstone, operation.expected_predecessor, true) ||
          !predecessorBytes || sha256(predecessorBytes) !== operation.expected_predecessor_sha256) {
        throw new NativeCrossDirectoryTransactionError('Predecessor tombstone identity or digest changed', 'UNCERTAIN');
      }
    }
    const stage = entry(source, operation.stage_name);
    if (!stage || stage.type !== 'file') {
      throw new NativeCrossDirectoryTransactionError('Staged cross-directory bytes are absent', 'UNCERTAIN');
    }
    const stagedFile = source.openRead(operation.stage_name);
    try {
      source.assertEntryIdentity(operation.stage_name, stagedFile);
      const stagedBytes = stagedFile.read(MAX_FILE_BYTES + 1);
      stagedFile.assertUnchanged();
      source.assertEntryIdentity(operation.stage_name, stagedFile);
      if (stagedBytes.length !== operation.byte_length || sha256(stagedBytes) !== operation.sha256) {
        throw new NativeCrossDirectoryTransactionError('Staged cross-directory bytes failed digest verification', 'CORRUPT');
      }
      source.publishFileBetween(operation.stage_name, stagedFile, target, operation.target_name, true);
    } finally { stagedFile.close(); }
    this.onPhase?.('after_target_published_before_participant_sync', index);
    target.sync();
    this.onPhase?.('after_participant_sync', index);
  }

  private verifyCommittedTargets(journal: Journal): void {
    for (const operation of journal.operations) {
      const target = this.participant(operation.target_participant);
      const bytes = readFile(target, operation.target_name, MAX_FILE_BYTES);
      if (!bytes || bytes.length !== operation.byte_length || sha256(bytes) !== operation.sha256) {
        throw new NativeCrossDirectoryTransactionError('Committed target does not match journal digest', 'UNCERTAIN');
      }
      const tombstone = entry(target, operation.tombstone_name);
      if (operation.expected_predecessor) {
        const predecessorBytes = tombstone
          ? readFile(target, operation.tombstone_name, MAX_FILE_BYTES, operation.expected_predecessor, true)
          : null;
        if (!tombstone || !sameFileIdentity(tombstone, operation.expected_predecessor, true) ||
            !predecessorBytes || sha256(predecessorBytes) !== operation.expected_predecessor_sha256) {
          throw new NativeCrossDirectoryTransactionError('Committed target predecessor tombstone identity/digest is missing or changed', 'UNCERTAIN');
        }
      } else if (tombstone) {
        throw new NativeCrossDirectoryTransactionError('Create-only committed target has an unexpected tombstone', 'UNCERTAIN');
      }
    }
  }

  private writeReceipt(journal: Journal): void {
    const name = RECEIPT_PREFIX + journal.transaction_id + '.json';
    const existing = readFile(this.root, name, MAX_JOURNAL_BYTES);
    const body = { ...journal };
    const receipt: Receipt = { ...body, receipt_sha256: sha256(canonical(body)) };
    const bytes = canonical(receipt);
    if (existing) {
      if (!existing.equals(bytes)) throw new NativeCrossDirectoryTransactionError('Conflicting transaction completion receipt', 'CORRUPT');
      return;
    }
    const stage = `${STAGE_PREFIX}${journal.transaction_id}-receipt`;
    writeAndPublish(this.root, stage, name, bytes);
    this.onPhase?.('after_receipt_durable_before_journal_unlink');
  }

  private removeJournal(): void {
    const metadata = entry(this.root, JOURNAL_NAME);
    if (!metadata) return;
    const pinned = this.root.openRead(JOURNAL_NAME);
    try {
      this.root.assertEntryIdentity(JOURNAL_NAME, pinned);
      const outcome = this.root.unlinkPinned(JOURNAL_NAME, pinned);
      if (outcome !== 'removed') {
        throw new NativeCrossDirectoryTransactionError(`Root journal removal is uncertain: ${outcome}`, 'UNCERTAIN');
      }
    } finally { pinned.close(); }
  }

  private verifyReceiptArtifacts(receipt: Receipt): void {
    this.openJournalParticipants(receipt);
    for (const operation of receipt.operations) {
      const target = this.participant(operation.target_participant);
      const tombstone = entry(target, operation.tombstone_name);
      if (operation.expected_predecessor) {
        const predecessorBytes = tombstone
          ? readFile(target, operation.tombstone_name, MAX_FILE_BYTES, operation.expected_predecessor, true)
          : null;
        if (!tombstone || !predecessorBytes ||
            sha256(predecessorBytes) !== operation.expected_predecessor_sha256) {
          throw new NativeCrossDirectoryTransactionError('Historical predecessor tombstone identity/digest is missing or changed', 'UNCERTAIN');
        }
      } else if (tombstone) {
        throw new NativeCrossDirectoryTransactionError('Historical create-only operation has an unexpected tombstone', 'UNCERTAIN');
      }
    }
  }

  private validateReceiptSet(skipTargetKeys = new Set<string>()): void {
    const receiptEntries = this.root.listEntries().filter(item => item.name.startsWith(RECEIPT_PREFIX));
    if (receiptEntries.length > MAX_RECEIPTS) {
      throw new NativeCrossDirectoryTransactionError('Completion receipt count exceeds the recovery limit', 'LIMIT');
    }
    const receipts: Receipt[] = [];
    for (const metadata of receiptEntries) {
      if (metadata.type !== 'file') {
        throw new NativeCrossDirectoryTransactionError('Receipt namespace contains a non-file entry', 'CORRUPT');
      }
      const bytes = readFile(this.root, metadata.name, MAX_JOURNAL_BYTES);
      if (!bytes) throw new NativeCrossDirectoryTransactionError('Completion receipt disappeared during validation', 'UNCERTAIN');
      const receipt = validateReceipt(decodeCanonical(bytes));
      if (metadata.name !== RECEIPT_PREFIX + receipt.transaction_id + '.json') {
        throw new NativeCrossDirectoryTransactionError('Completion receipt filename does not match its transaction identity', 'CORRUPT');
      }
      receipts.push(receipt);
    }
    receipts.sort((a, b) => a.generation - b.generation);
    const latestByTarget = new Map<string, { receipt: Receipt; operation: OperationRecord }>();
    let expectedGeneration = 1;
    for (const receipt of receipts) {
      if (receipt.generation !== expectedGeneration) {
        throw new NativeCrossDirectoryTransactionError('Completion receipt generation sequence has a gap or duplicate', 'CORRUPT');
      }
      expectedGeneration += 1;
      this.verifyReceiptArtifacts(receipt);
      this.closeParticipants();
      for (const operation of receipt.operations) {
        latestByTarget.set(operation.target_participant + '/' + operation.target_name,
          { receipt, operation });
      }
    }
    this.currentGeneration = receipts.length;

    const latestByReceipt = new Map<string, { receipt: Receipt; operations: OperationRecord[] }>();
    for (const [targetKey, value] of latestByTarget.entries()) {
      if (skipTargetKeys.has(targetKey)) continue;
      const group = latestByReceipt.get(value.receipt.transaction_id) ?? {
        receipt: value.receipt, operations: [],
      };
      group.operations.push(value.operation);
      latestByReceipt.set(value.receipt.transaction_id, group);
    }
    for (const { receipt, operations } of latestByReceipt.values()) {
      this.openJournalParticipants(receipt);
      for (const operation of operations) {
        const target = this.participant(operation.target_participant);
        const bytes = readFile(target, operation.target_name, MAX_FILE_BYTES);
        if (!bytes || bytes.length !== operation.byte_length || sha256(bytes) !== operation.sha256) {
          throw new NativeCrossDirectoryTransactionError('Latest committed target does not match its generation receipt', 'UNCERTAIN');
        }
      }
      this.closeParticipants();
    }
  }

  private recoverLocked(): void {
    const raw = readFile(this.root, JOURNAL_NAME, MAX_JOURNAL_BYTES);
    if (raw) {
      const journal = validateJournal(decodeCanonical(raw));
      const skipTargets = new Set(journal.operations.map(operation =>
        operation.target_participant + '/' + operation.target_name));
      this.validateReceiptSet(skipTargets);
      const existingReceipt = entry(this.root, RECEIPT_PREFIX + journal.transaction_id + '.json');
      const expectedGeneration = existingReceipt ? this.currentGeneration : this.currentGeneration + 1;
      if (journal.generation !== expectedGeneration) {
        throw new NativeCrossDirectoryTransactionError('Root journal generation does not follow durable completion receipts', 'CORRUPT');
      }
      this.openJournalParticipants(journal);
      this.applyJournal(journal);
      this.writeReceipt(journal);
      this.removeJournal();
      this.onPhase?.('after_journal_unlinked_before_root_sync');
      this.root.sync();
      this.currentGeneration = journal.generation;
      this.onPhase?.('after_root_sync');
    }
    this.validateReceiptSet();
  }

  private closeParticipants(): void {
    const names = [...this.opened.keys()].sort().reverse();
    for (const name of names) {
      const directory = this.opened.get(name)!;
      if (this.lockedParticipants.has(name)) {
        try { directory.unlock(); } catch { /* preserve primary transaction outcome */ }
        this.lockedParticipants.delete(name);
      }
      try { directory.close(); } catch { /* preserve primary transaction outcome */ }
    }
    this.opened.clear();
  }
}
