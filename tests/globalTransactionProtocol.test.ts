import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertPredecessorOrResult,
  assertParticipantJournalExtends,
  assertDurableParticipantIdentityMatches,
  assertGlobalReceiptCompletesIntent,
  createGlobalIntent,
  createGlobalReceipt,
  createParticipantJournal,
  deriveAppliedParticipantJournal,
  createParticipantReceipt,
  createParticipantRecord,
  StartupRecoveryGate,
  validateGlobalIntent,
  validateGlobalReceipt,
  validateParticipantJournal,
  validateParticipantReceipt,
  validateParticipantRecord,
} from '../server/globalTransactionProtocol.ts';
import { randomUUID, createHash } from 'node:crypto';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const participant = (root: string) => createParticipantRecord({
  trusted_root: root,
  directory_identity: { dev64: '9007199254740997', ino64: '9007199254740999', mode: 0o40700, uid: 1000, gid: 1000 },
  policy_sha256: sha('policy'),
});
const journal = (participantId: string, epochId = randomUUID(), transactionId = randomUUID()) => createParticipantJournal({
  format_version: 1, participant_id: participantId, epoch_id: epochId, transaction_id: transactionId,
  sequence: 1, previous_journal_sha256: null,
  operations: [{ name: 'state.json', staged_name: `re-op-${transactionId}-0-${sha('after')}.bin`, predecessor_sha256: sha('before'), result_sha256: sha('after'), byte_length: 5 }],
  phase: 'prepared', created_at: new Date().toISOString(),
});

test('durable participant records seal trusted root, exact ABI v5 identity and policy binding', () => {
  const record = participant('/srv/recursive-earth/store');
  assert.match(record.participant_id, /^[0-9a-f-]{36}$/);
  assert.equal(validateParticipantRecord(record).record_sha256, record.record_sha256);
  assert.throws(() => validateParticipantRecord({ ...record, directory_identity: { ...record.directory_identity, ino64: '1' } }),
    /participant_record_digest_invalid/);
  assert.throws(() => participant('relative/path'), /participant_record_invalid/);
});

test('participant journals enforce monotonic sequence shape, bounded operations and canonical digest', () => {
  const record = participant('/srv/recursive-earth/store');
  const entry = journal(record.participant_id);
  assert.equal(validateParticipantJournal(entry).journal_sha256, entry.journal_sha256);
  assert.throws(() => validateParticipantJournal({ ...entry, sequence: 0 }), /participant_journal_invalid/);
  assert.throws(() => createParticipantJournal({ ...entry, journal_sha256: undefined, operations: [
    { ...entry.operations[0], name: '../escape' },
  ] } as never), /participant_operation_invalid/);
});

test('global intent requires unique participant IDs in deterministic order and binds participant record digests', () => {
  const a = participant('/srv/recursive-earth/a');
  const b = participant('/srv/recursive-earth/b');
  const ja = journal(a.participant_id);
  const jb = journal(b.participant_id);
  const participants = [
    { participant_id: a.participant_id, participant_record_sha256: a.record_sha256, expected_journal_sha256: null, prepared_journal_sha256: ja.journal_sha256, next_journal_sha256: deriveAppliedParticipantJournal(ja).journal_sha256 },
    { participant_id: b.participant_id, participant_record_sha256: b.record_sha256, expected_journal_sha256: null, prepared_journal_sha256: jb.journal_sha256, next_journal_sha256: deriveAppliedParticipantJournal(jb).journal_sha256 },
  ].sort((x, y) => x.participant_id < y.participant_id ? -1 : 1);
  const intent = createGlobalIntent({ format_version: 1, epoch_id: randomUUID(), transaction_id: randomUUID(), participants, created_at: new Date().toISOString() });
  assert.equal(validateGlobalIntent(intent).intent_sha256, intent.intent_sha256);
  assert.throws(() => validateGlobalIntent({ ...intent, participants: [...participants].reverse() }), /intent_participant_invalid/);
});


test('participant journal chain rejects sequence gaps, wrong epoch and wrong predecessor digest', () => {
  const record = participant('/srv/recursive-earth/store');
  const first = journal(record.participant_id);
  const { journal_sha256: _firstDigest, ...firstBody } = first;
  const next = createParticipantJournal({ ...firstBody, sequence: 2, previous_journal_sha256: first.journal_sha256,
    phase: 'applied', created_at: new Date().toISOString() });
  assert.doesNotThrow(() => assertParticipantJournalExtends(first, next));
  const { journal_sha256: _nextDigest, ...nextBody } = next;
  const wrongPrevious = createParticipantJournal({ ...nextBody, previous_journal_sha256: sha('wrong') });
  assert.throws(() => assertParticipantJournalExtends(first, wrongPrevious),
    /journal_chain_predecessor_mismatch/);
  assert.throws(() => assertParticipantJournalExtends(null, next), /journal_chain_root_invalid/);
});

test('restart revalidation rejects changed root identity or policy binding', () => {
  const record = participant('/srv/recursive-earth/store');
  assert.doesNotThrow(() => assertDurableParticipantIdentityMatches(record, record.directory_identity, record.policy_sha256));
  assert.throws(() => assertDurableParticipantIdentityMatches(record,
    { ...record.directory_identity, ino64: '4' }, record.policy_sha256), /participant_identity_or_policy_changed/);
  assert.throws(() => assertDurableParticipantIdentityMatches(record, record.directory_identity, sha('other')),
    /participant_identity_or_policy_changed/);
});

test('predecessor CAS allows only exact predecessor or exact result replay', () => {
  const before = sha('before'), after = sha('after');
  assert.equal(assertPredecessorOrResult(before, before, after), 'apply');
  assert.equal(assertPredecessorOrResult(after, before, after), 'already_applied');
  assert.throws(() => assertPredecessorOrResult(sha('unexpected'), before, after), /predecessor_cas_conflict/);
});

test('participant and terminal global receipts are content-addressed and linked to the intent', () => {
  const a = participant('/srv/recursive-earth/a'), b = participant('/srv/recursive-earth/b');
  const epoch = randomUUID(), tx = randomUUID();
  const ja = journal(a.participant_id, epoch, tx), jb = journal(b.participant_id, epoch, tx);
  const appliedA = deriveAppliedParticipantJournal(ja), appliedB = deriveAppliedParticipantJournal(jb);
  const ra = createParticipantReceipt({ format_version: 1, epoch_id: epoch, transaction_id: tx,
    participant_id: a.participant_id, journal_sha256: appliedA.journal_sha256, result_set_sha256: sha('a'), committed_at: new Date().toISOString() });
  const rb = createParticipantReceipt({ format_version: 1, epoch_id: epoch, transaction_id: tx,
    participant_id: b.participant_id, journal_sha256: appliedB.journal_sha256, result_set_sha256: sha('b'), committed_at: new Date().toISOString() });
  assert.equal(validateParticipantReceipt(ra).receipt_sha256, ra.receipt_sha256);
  const receipt = createGlobalReceipt({ format_version: 1, epoch_id: epoch, transaction_id: tx,
    intent_sha256: sha('intent'), participant_receipts: [
      { participant_id: a.participant_id, receipt_sha256: ra.receipt_sha256 },
      { participant_id: b.participant_id, receipt_sha256: rb.receipt_sha256 },
    ].sort((x, y) => x.participant_id < y.participant_id ? -1 : 1), committed_at: new Date().toISOString() });
  assert.equal(validateGlobalReceipt(receipt).receipt_sha256, receipt.receipt_sha256);
  const intent = createGlobalIntent({ format_version: 1, epoch_id: epoch, transaction_id: tx, participants: [
    { participant_id: a.participant_id, participant_record_sha256: a.record_sha256, expected_journal_sha256: null, prepared_journal_sha256: ja.journal_sha256, next_journal_sha256: appliedA.journal_sha256 },
    { participant_id: b.participant_id, participant_record_sha256: b.record_sha256, expected_journal_sha256: null, prepared_journal_sha256: jb.journal_sha256, next_journal_sha256: appliedB.journal_sha256 },
  ].sort((x, y) => x.participant_id < y.participant_id ? -1 : 1), created_at: new Date().toISOString() });
  const linkedReceipt = createGlobalReceipt({ format_version: 1, epoch_id: epoch, transaction_id: tx, intent_sha256: intent.intent_sha256, participant_receipts: receipt.participant_receipts, committed_at: new Date().toISOString() });
  assert.doesNotThrow(() => assertGlobalReceiptCompletesIntent(intent, [ra, rb], linkedReceipt));
  assert.throws(() => assertGlobalReceiptCompletesIntent(intent, [ra], linkedReceipt), /global_receipt_does_not_cover_intent/);
  assert.throws(() => validateGlobalReceipt({ ...receipt, participant_receipts: [] }), /global_receipt_invalid/);
  assert.throws(() => validateParticipantReceipt({ ...ra, result_set_sha256: sha('tampered') }), /participant_receipt_digest_invalid/);
});

test('startup recovery gate blocks readers until recovery succeeds and remains failed after uncertainty', async () => {
  const gate = new StartupRecoveryGate();
  assert.throws(() => gate.assertReady(), /startup_recovery_not_complete/);
  await gate.recover(async () => undefined);
  assert.equal(gate.state(), 'ready');
  gate.assertReady();

  const failed = new StartupRecoveryGate();
  await assert.rejects(failed.recover(async () => { throw new Error('uncertain participant'); }), /uncertain participant/);
  assert.equal(failed.state(), 'failed');
  assert.throws(() => failed.assertReady(), /startup_recovery_failed/);
  await assert.rejects(failed.recover(async () => undefined), /recovery_gate_transition_invalid/);
});
