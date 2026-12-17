import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertCompletionTaskInvariant,
  claimCompletionTask,
  failCompletionTask,
  finishCompletionTask,
  renewCompletionLease,
  saveCompletionCheckpoint,
  type CompletionTask,
} from '../server/completionAgent';

const digest = 'a'.repeat(64);
const base: CompletionTask = {
  task_id: 'task-1',
  idempotency_key: 'idem-1',
  task_type: 'evidence.scan',
  payload_digest: digest,
  status: 'queued',
  attempt: 0,
  max_attempts: 3,
  revision: 0,
  created_at: '2026-12-16T00:00:00.000Z',
  updated_at: '2026-12-16T00:00:00.000Z',
  lease: null,
  checkpoint: null,
  owner_approval_required: false,
  owner_approval_reference: null,
};

test('task invariant rejects lease/status disagreement and malformed digests', () => {
  assert.throws(() => assertCompletionTaskInvariant({ ...base, status: 'leased' }), /must carry one/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, payload_digest: 'bad' }), /SHA-256/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, status: 'unknown' as CompletionTask['status'] }), /status is invalid/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, status: 'succeeded' }), /durable checkpoint/);
  assert.throws(() => assertCompletionTaskInvariant({
    ...base,
    checkpoint: { sequence: 0, state_digest: digest, created_at: base.created_at },
  }), /Checkpoint sequence or digest/);
});

test('claim increments attempt and revision and issues a bounded lease', () => {
  const claimed = claimCompletionTask(base, 'worker-a', 'opaque-token', '2026-12-16T00:01:00.000Z', 30_000);
  assert.equal(claimed.status, 'leased');
  assert.equal(claimed.attempt, 1);
  assert.equal(claimed.revision, 1);
  assert.equal(claimed.lease?.owner, 'worker-a');
  assert.throws(() => claimCompletionTask(claimed, 'worker-b', 'other-token', '2026-12-16T00:01:10.000Z', 30_000), /not claimable/);
});

test('expired lease can be reclaimed, but exhausted retries cannot', () => {
  const claimed = claimCompletionTask(base, 'worker-a', 'token-a', '2026-12-16T00:01:00.000Z', 1_000);
  const reclaimed = claimCompletionTask(claimed, 'worker-b', 'token-b', '2026-12-16T00:01:01.000Z', 1_000);
  assert.equal(reclaimed.attempt, 2);
  assert.equal(reclaimed.lease?.owner, 'worker-b');
  assert.throws(() => claimCompletionTask({ ...reclaimed, attempt: 3 }, 'worker-c', 'token-c', '2026-12-16T00:02:00.000Z', 1_000), /retry limit/);
});

test('lease renewal and checkpoint writes require the current unexpired owner token', () => {
  const claimed = claimCompletionTask(base, 'worker-a', 'token-a', '2026-12-16T00:01:00.000Z', 30_000);
  assert.throws(() => renewCompletionLease(claimed, 'worker-b', 'token-a', '2026-12-16T00:01:01.000Z', 30_000), /ownership mismatch/);
  const renewed = renewCompletionLease(claimed, 'worker-a', 'token-a', '2026-12-16T00:01:01.000Z', 60_000);
  const checkpointed = saveCompletionCheckpoint(renewed, 'worker-a', 'token-a', 1, digest, '2026-12-16T00:01:02.000Z');
  assert.equal(checkpointed.checkpoint?.sequence, 1);
  assert.throws(() => saveCompletionCheckpoint(checkpointed, 'worker-a', 'token-a', 3, digest, '2026-12-16T00:01:03.000Z'), /advance exactly once/);
  assert.throws(() => saveCompletionCheckpoint(checkpointed, 'worker-a', 'wrong-token', 2, digest, '2026-12-16T00:01:03.000Z'), /ownership mismatch/);
});

test('success requires a checkpoint and a pre-persisted Owner approval reference', () => {
  const claimed = claimCompletionTask(base, 'worker-a', 'token-a', '2026-12-16T00:01:00.000Z', 30_000);
  assert.throws(() => finishCompletionTask(claimed, 'worker-a', 'token-a', '2026-12-16T00:01:01.000Z'), /checkpoint/);
  const checkpointed = saveCompletionCheckpoint(claimed, 'worker-a', 'token-a', 1, digest, '2026-12-16T00:01:01.000Z');
  const gated = { ...checkpointed, owner_approval_required: true };
  assert.throws(() => finishCompletionTask(gated, 'worker-a', 'token-a', '2026-12-16T00:01:02.000Z'), /Owner approval/);

  // The worker transition accepts no approval argument. The reference must already
  // have been persisted by a separate Owner-authenticated and audited operation.
  const ownerApproved = { ...gated, owner_approval_reference: 'owner-approval-42' };
  const done = finishCompletionTask(ownerApproved, 'worker-a', 'token-a', '2026-12-16T00:01:02.000Z');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.lease, null);
  assert.equal(done.owner_approval_reference, 'owner-approval-42');
});

test('failure releases the lease and does not erase the last checkpoint', () => {
  const claimed = claimCompletionTask(base, 'worker-a', 'token-a', '2026-12-16T00:01:00.000Z', 30_000);
  const checkpointed = saveCompletionCheckpoint(claimed, 'worker-a', 'token-a', 1, digest, '2026-12-16T00:01:01.000Z');
  const failed = failCompletionTask(checkpointed, 'worker-a', 'token-a', '2026-12-16T00:01:02.000Z');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.lease, null);
  assert.equal(failed.checkpoint?.state_digest, digest);
});


test('task identifiers reject malformed UTF-16 and boundary controls without rewriting Unicode', () => {
  assert.doesNotThrow(() => assertCompletionTaskInvariant({
    ...base,
    task_id: 'opaque-\u00e9',
    idempotency_key: 'opaque-e\u0301',
  }));
  assert.throws(() => assertCompletionTaskInvariant({ ...base, task_id: ' leading' }), /boundary whitespace/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, idempotency_key: 'trailing ' }), /boundary whitespace/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, task_id: 'bad\u0000id' }), /control characters/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, task_id: 'bad\ud800id' }), /unpaired UTF-16 surrogate/);
  assert.throws(() => assertCompletionTaskInvariant({ ...base, idempotency_key: 'bad\udc00id' }), /unpaired UTF-16 surrogate/);
});
