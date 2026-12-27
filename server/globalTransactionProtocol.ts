import { createHash, randomUUID } from 'node:crypto';

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COMPONENT = /^[A-Za-z0-9._-]{1,180}$/;
const MAX_PARTICIPANTS = 16;
const MAX_OPERATIONS = 8;

export interface DurableDirectoryIdentity {
  dev64: string;
  ino64: string;
  mode: number;
  uid: number;
  gid: number;
}
export interface ParticipantRecordBody {
  format_version: 1;
  participant_id: string;
  trusted_root: string;
  directory_identity: DurableDirectoryIdentity;
  policy_sha256: string;
  created_at: string;
}
export interface ParticipantRecord extends ParticipantRecordBody { record_sha256: string; }
export interface ParticipantOperation {
  name: string;
  staged_name: string;
  predecessor_sha256: string | null;
  result_sha256: string;
  byte_length: number;
}
export interface ParticipantJournalBody {
  format_version: 1;
  participant_id: string;
  epoch_id: string;
  transaction_id: string;
  sequence: number;
  previous_journal_sha256: string | null;
  operations: ParticipantOperation[];
  phase: 'prepared' | 'applied' | 'receipted';
  created_at: string;
}
export interface ParticipantJournal extends ParticipantJournalBody { journal_sha256: string; }
export interface GlobalParticipantIntent {
  participant_id: string;
  participant_record_sha256: string;
  expected_journal_sha256: string | null;
  prepared_journal_sha256: string;
  next_journal_sha256: string;
}
export interface GlobalIntentBody {
  format_version: 1;
  epoch_id: string;
  transaction_id: string;
  participants: GlobalParticipantIntent[];
  created_at: string;
}
export interface GlobalIntent extends GlobalIntentBody { intent_sha256: string; }
export interface ParticipantReceipt {
  format_version: 1;
  epoch_id: string;
  transaction_id: string;
  participant_id: string;
  journal_sha256: string;
  result_set_sha256: string;
  committed_at: string;
  receipt_sha256: string;
}
export interface GlobalReceiptBody {
  format_version: 1;
  epoch_id: string;
  transaction_id: string;
  intent_sha256: string;
  participant_receipts: Array<{ participant_id: string; receipt_sha256: string }>;
  committed_at: string;
}
export interface GlobalReceipt extends GlobalReceiptBody { receipt_sha256: string; }

function digest(domain: string, body: object): string {
  return createHash('sha256').update(domain, 'utf8').update(JSON.stringify(body), 'utf8').digest('hex');
}
function fail(message: string): never { throw new Error(`global_transaction_${message}`); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('object_invalid');
  return value as Record<string, unknown>;
}
function safeTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function safeUnsigned(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);
}
function safeSha(value: unknown): value is string { return typeof value === 'string' && SHA256.test(value); }
function safeUuid(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }

export function createParticipantRecord(input: Omit<ParticipantRecordBody, 'format_version' | 'participant_id' | 'created_at'> & {
  participant_id?: string; created_at?: string;
}): ParticipantRecord {
  const body: ParticipantRecordBody = {
    format_version: 1,
    participant_id: input.participant_id ?? randomUUID(),
    trusted_root: input.trusted_root,
    directory_identity: input.directory_identity,
    policy_sha256: input.policy_sha256,
    created_at: input.created_at ?? new Date().toISOString(),
  };
  validateParticipantRecordBody(body);
  return { ...body, record_sha256: digest('RE-PARTICIPANT-RECORD-V1\n', body) };
}
function validateParticipantRecordBody(value: unknown): ParticipantRecordBody {
  const item = object(value);
  const identity = object(item.directory_identity);
  if (item.format_version !== 1 || !safeUuid(item.participant_id) ||
      typeof item.trusted_root !== 'string' || !item.trusted_root.startsWith('/') ||
      item.trusted_root.includes('\0') || !safeSha(item.policy_sha256) || !safeTime(item.created_at) ||
      !safeUnsigned(identity.dev64) || !safeUnsigned(identity.ino64) ||
      !Number.isInteger(identity.mode) || ((identity.mode as number) & 0o170000) !== 0o040000 ||
      !Number.isInteger(identity.uid) || (identity.uid as number) < 0 || (identity.uid as number) > 0xffffffff ||
      !Number.isInteger(identity.gid) || (identity.gid as number) < 0 || (identity.gid as number) > 0xffffffff) {
    fail('participant_record_invalid');
  }
  return item as unknown as ParticipantRecordBody;
}
export function validateParticipantRecord(value: unknown): ParticipantRecord {
  const item = object(value);
  const { record_sha256, ...body } = item;
  validateParticipantRecordBody(body);
  if (!safeSha(record_sha256) || digest('RE-PARTICIPANT-RECORD-V1\n', body) !== record_sha256) fail('participant_record_digest_invalid');
  return item as unknown as ParticipantRecord;
}

export function createParticipantJournal(body: ParticipantJournalBody): ParticipantJournal {
  validateParticipantJournalBody(body);
  return { ...body, journal_sha256: digest('RE-PARTICIPANT-JOURNAL-V1\n', body) };
}
function validateParticipantJournalBody(value: unknown): ParticipantJournalBody {
  const item = object(value);
  if (item.format_version !== 1 || !safeUuid(item.participant_id) || !safeUuid(item.epoch_id) ||
      !safeUuid(item.transaction_id) || !Number.isSafeInteger(item.sequence) || (item.sequence as number) < 1 ||
      !(item.previous_journal_sha256 === null || safeSha(item.previous_journal_sha256)) ||
      !Array.isArray(item.operations) || item.operations.length < 1 || item.operations.length > MAX_OPERATIONS ||
      !['prepared', 'applied', 'receipted'].includes(String(item.phase)) || !safeTime(item.created_at)) fail('participant_journal_invalid');
  const names = new Set<string>();
  for (const [index, raw] of item.operations.entries()) {
    const op = object(raw);
    const expectedStage = `re-op-${item.transaction_id}-${index}-${String(op.result_sha256)}.bin`;
    if (typeof op.name !== 'string' || !COMPONENT.test(op.name) || op.name === '.' || op.name === '..' ||
        typeof op.staged_name !== 'string' || op.staged_name !== expectedStage || names.has(op.name) || op.name.startsWith('re-') || op.name.startsWith('.re-') || !(op.predecessor_sha256 === null || safeSha(op.predecessor_sha256)) ||
        !safeSha(op.result_sha256) || !Number.isSafeInteger(op.byte_length) ||
        (op.byte_length as number) < 0 || (op.byte_length as number) > 128 * 1024 * 1024) fail('participant_operation_invalid');
    names.add(op.name);
  }
  return item as unknown as ParticipantJournalBody;
}
export function deriveAppliedParticipantJournal(prepared: ParticipantJournal): ParticipantJournal {
  const checked = validateParticipantJournal(prepared);
  if (checked.phase !== 'prepared') fail('prepared_journal_phase_required');
  const { journal_sha256: _preparedDigest, ...body } = checked;
  return createParticipantJournal({ ...body, phase: 'applied' });
}

export function validateParticipantJournal(value: unknown): ParticipantJournal {
  const item = object(value);
  const { journal_sha256, ...body } = item;
  validateParticipantJournalBody(body);
  if (!safeSha(journal_sha256) || digest('RE-PARTICIPANT-JOURNAL-V1\n', body) !== journal_sha256) fail('participant_journal_digest_invalid');
  return item as unknown as ParticipantJournal;
}

export function createGlobalIntent(body: GlobalIntentBody): GlobalIntent {
  validateGlobalIntentBody(body);
  return { ...body, intent_sha256: digest('RE-GLOBAL-INTENT-V1\n', body) };
}
function validateGlobalIntentBody(value: unknown): GlobalIntentBody {
  const item = object(value);
  if (item.format_version !== 1 || !safeUuid(item.epoch_id) || !safeUuid(item.transaction_id) ||
      !safeTime(item.created_at) || !Array.isArray(item.participants) ||
      item.participants.length < 2 || item.participants.length > MAX_PARTICIPANTS) fail('intent_invalid');
  const ids = new Set<string>();
  let previous = '';
  for (const raw of item.participants) {
    const participant = object(raw);
    if (!safeUuid(participant.participant_id) || participant.participant_id <= previous ||
        ids.has(participant.participant_id) || !safeSha(participant.participant_record_sha256) ||
        !(participant.expected_journal_sha256 === null || safeSha(participant.expected_journal_sha256)) ||
        !safeSha(participant.prepared_journal_sha256) || !safeSha(participant.next_journal_sha256) ||
        participant.prepared_journal_sha256 === participant.next_journal_sha256) fail('intent_participant_invalid');
    previous = participant.participant_id;
    ids.add(participant.participant_id);
  }
  return item as unknown as GlobalIntentBody;
}
export function validateGlobalIntent(value: unknown): GlobalIntent {
  const item = object(value);
  const { intent_sha256, ...body } = item;
  validateGlobalIntentBody(body);
  if (!safeSha(intent_sha256) || digest('RE-GLOBAL-INTENT-V1\n', body) !== intent_sha256) fail('intent_digest_invalid');
  return item as unknown as GlobalIntent;
}

export function createParticipantReceipt(body: Omit<ParticipantReceipt, 'receipt_sha256'>): ParticipantReceipt {
  if (body.format_version !== 1 || !safeUuid(body.epoch_id) || !safeUuid(body.transaction_id) ||
      !safeUuid(body.participant_id) || !safeSha(body.journal_sha256) || !safeSha(body.result_set_sha256) ||
      !safeTime(body.committed_at)) fail('participant_receipt_invalid');
  return { ...body, receipt_sha256: digest('RE-PARTICIPANT-RECEIPT-V1\n', body) };
}
export function validateParticipantReceipt(value: unknown): ParticipantReceipt {
  const item = object(value);
  const { receipt_sha256, ...body } = item;
  const expected = createParticipantReceipt(body as Omit<ParticipantReceipt, 'receipt_sha256'>);
  if (expected.receipt_sha256 !== receipt_sha256) fail('participant_receipt_digest_invalid');
  return item as unknown as ParticipantReceipt;
}
export function createGlobalReceipt(body: GlobalReceiptBody): GlobalReceipt {
  if (body.format_version !== 1 || !safeUuid(body.epoch_id) || !safeUuid(body.transaction_id) ||
      !safeSha(body.intent_sha256) || !safeTime(body.committed_at) ||
      !Array.isArray(body.participant_receipts) || body.participant_receipts.length < 2 ||
      body.participant_receipts.length > MAX_PARTICIPANTS) fail('global_receipt_invalid');
  const ids = new Set<string>();
  let previous = '';
  for (const item of body.participant_receipts) {
    if (!safeUuid(item.participant_id) || item.participant_id <= previous || ids.has(item.participant_id) ||
        !safeSha(item.receipt_sha256)) fail('global_receipt_participant_invalid');
    previous = item.participant_id;
    ids.add(item.participant_id);
  }
  return { ...body, receipt_sha256: digest('RE-GLOBAL-RECEIPT-V1\n', body) };
}
export function validateGlobalReceipt(value: unknown): GlobalReceipt {
  const item = object(value);
  const { receipt_sha256, ...body } = item;
  const expected = createGlobalReceipt(body as unknown as GlobalReceiptBody);
  if (expected.receipt_sha256 !== receipt_sha256) fail('global_receipt_digest_invalid');
  return item as unknown as GlobalReceipt;
}

/** A target already at the exact result generation is an idempotent replay; any other generation conflicts. */
export function assertPredecessorOrResult(actualSha256: string | null, predecessorSha256: string | null, resultSha256: string): 'apply' | 'already_applied' {
  if (actualSha256 === resultSha256) return 'already_applied';
  if (actualSha256 === predecessorSha256) return 'apply';
  fail('predecessor_cas_conflict');
}


/** Validate a journal successor across transaction and restart-epoch boundaries.
 * The participant identity, exact predecessor digest, and monotonic sequence bind
 * the chain; epoch and transaction IDs identify each record, not the whole chain.
 */
export function assertParticipantJournalExtends(
  previous: ParticipantJournal | null,
  next: ParticipantJournal,
): void {
  validateParticipantJournal(next);
  if (previous === null) {
    if (next.sequence !== 1 || next.previous_journal_sha256 !== null) fail('journal_chain_root_invalid');
    return;
  }
  validateParticipantJournal(previous);
  if (next.participant_id !== previous.participant_id ||
      next.sequence !== previous.sequence + 1 ||
      next.previous_journal_sha256 !== previous.journal_sha256) fail('journal_chain_predecessor_mismatch');
}

/** Require a reopened descriptor and policy to match the durable participant record exactly. */
export function assertDurableParticipantIdentityMatches(
  record: ParticipantRecord,
  actual: DurableDirectoryIdentity,
  actualPolicySha256: string,
): void {
  validateParticipantRecord(record);
  if (!actual || actual.dev64 !== record.directory_identity.dev64 ||
      actual.ino64 !== record.directory_identity.ino64 ||
      actual.mode !== record.directory_identity.mode ||
      actual.uid !== record.directory_identity.uid ||
      actual.gid !== record.directory_identity.gid ||
      actualPolicySha256 !== record.policy_sha256) fail('participant_identity_or_policy_changed');
}

/** The terminal receipt must cover exactly the participants and receipts named by the durable intent. */
export function assertGlobalReceiptCompletesIntent(
  intent: GlobalIntent,
  receipts: readonly ParticipantReceipt[],
  globalReceipt: GlobalReceipt,
): void {
  validateGlobalIntent(intent);
  validateGlobalReceipt(globalReceipt);
  if (globalReceipt.epoch_id !== intent.epoch_id ||
      globalReceipt.transaction_id !== intent.transaction_id ||
      globalReceipt.intent_sha256 !== intent.intent_sha256 ||
      receipts.length !== intent.participants.length ||
      globalReceipt.participant_receipts.length !== intent.participants.length) fail('global_receipt_does_not_cover_intent');
  const receiptById = new Map<string, ParticipantReceipt>();
  for (const raw of receipts) {
    const receipt = validateParticipantReceipt(raw);
    if (receipt.epoch_id !== intent.epoch_id || receipt.transaction_id !== intent.transaction_id ||
        receiptById.has(receipt.participant_id)) fail('participant_receipt_set_invalid');
    receiptById.set(receipt.participant_id, receipt);
  }
  for (const expected of intent.participants) {
    const receipt = receiptById.get(expected.participant_id);
    const terminal = globalReceipt.participant_receipts.find((item) => item.participant_id === expected.participant_id);
    if (!receipt || receipt.journal_sha256 !== expected.next_journal_sha256 ||
        !terminal || terminal.receipt_sha256 !== receipt.receipt_sha256) fail('global_receipt_participant_mismatch');
  }
}

export type RecoveryGateState = 'closed' | 'recovering' | 'ready' | 'failed';
/** Startup remains closed until every global intent is verified and rolled forward. Failure is sticky for this process. */
export class StartupRecoveryGate {
  private current: RecoveryGateState = 'closed';
  private failure: Error | undefined;
  state(): RecoveryGateState { return this.current; }
  assertReady(): void {
    if (this.current !== 'ready') throw new Error(this.failure ? 'startup_recovery_failed' : 'startup_recovery_not_complete');
  }
  async recover(runRecovery: () => Promise<void>): Promise<void> {
    if (this.current !== 'closed') fail('recovery_gate_transition_invalid');
    this.current = 'recovering';
    try {
      await runRecovery();
      this.current = 'ready';
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
      this.current = 'failed';
      throw this.failure;
    }
  }
}
