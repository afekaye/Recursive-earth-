import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  commitJournalEnvelope,
  type PinnedJournalDirectory,
  type PinnedJournalLock,
  type PinnedJournalTemp,
} from '../server/completionAgentJournalTransaction';
import {
  decideCompletionTaskOwnerApproval,
  type OwnerApprovalAuthority,
  type OwnerApprovalStore,
  type OwnerApprovalTransaction,
  type OwnerApprovalRecord,
  type OwnerApprovalTaskSnapshot,
} from '../server/completionAgentOwnerApproval';

function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function envelope(revision: number): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ revision }));
}
function codec() {
  return {
    validate(bytes: Uint8Array) { JSON.parse(new TextDecoder().decode(bytes)); },
    decode(bytes: Uint8Array) {
      const value = JSON.parse(new TextDecoder().decode(bytes)) as { revision: number };
      return { revision: value.revision, sha256: digest(bytes) };
    },
    sha256: digest,
  };
}
function journalFixture(initial: Uint8Array | null, failSync = false, failRelease = false, failPublishAfterEffect = false, failReconcileReadback = false) {
  let current = initial;
  let released = 0;
  let published = false;
  const lock: PinnedJournalLock = {
    async assertCurrentIdentity() {},
    async release() { released++; if (failRelease) throw new Error('injected lock release failure'); },
  };
  const directory: PinnedJournalDirectory = {
    descriptorAnchored: true,
    async acquireStableLock() { return lock; },
    async readRegular() { return current; },
    async createExclusiveTemp() {
      let staged = new Uint8Array();
      return {
        async writeAll(bytes: Uint8Array) { staged = bytes.slice(); },
        async sync() {},
        async readBack() { return staged.slice(); },
        async close() {},
        get staged() { return staged; },
      } as PinnedJournalTemp;
    },
    async publishReplace(temp) {
      const bytes = (temp as PinnedJournalTemp & { staged?: Uint8Array }).staged;
      if (!bytes) throw new Error('test temp did not expose staged bytes');
      current = bytes.slice(); published = true;
      if (failPublishAfterEffect) throw new Error('injected lost publish acknowledgement after rename');
    },
    async syncDirectory() { if (failSync) throw new Error('injected directory fsync failure'); },
    async readBack() {
      if (failReconcileReadback && published) throw new Error('injected target reconciliation read failure');
      return current;
    },
    async unlinkTemp() {},
  };
  return { directory, get current() { return current; }, get released() { return released; }, get published() { return published; } };
}

test('descriptor journal transaction publishes, syncs, verifies and releases stable lock', async () => {
  const f = journalFixture(envelope(1));
  const result = await commitJournalEnvelope(f.directory, codec(), 1, envelope(2));
  assert.equal(result.status, 'committed');
  assert.equal(f.released, 1);
  assert.equal(JSON.parse(new TextDecoder().decode(f.current!)).revision, 2);
});

test('descriptor journal transaction detects revision conflict without publishing', async () => {
  const f = journalFixture(envelope(4));
  const result = await commitJournalEnvelope(f.directory, codec(), 3, envelope(4));
  assert.deepEqual(result, { status: 'conflict', actualRevision: 4 });
  assert.equal(f.published, false);
  assert.equal(f.released, 1);
});

test('descriptor journal transaction reports uncertain outcome after rename but failed directory fsync', async () => {
  const f = journalFixture(envelope(1), true);
  const result = await commitJournalEnvelope(f.directory, codec(), 1, envelope(2));
  assert.equal(result.status, 'commit_uncertain');
  assert.equal(f.published, true);
  assert.equal(f.released, 1);
});

test('descriptor journal transaction reconciles a lost publish acknowledgement after rename', async () => {
  const f = journalFixture(envelope(1), false, false, true);
  const result = await commitJournalEnvelope(f.directory, codec(), 1, envelope(2));
  assert.equal(result.status, 'committed');
  assert.equal(f.published, true);
  assert.equal(f.released, 1);
  assert.equal(JSON.parse(new TextDecoder().decode(f.current!)).revision, 2);
});

test('descriptor journal transaction retains artifacts and reports uncertainty when publish reconciliation fails', async () => {
  const f = journalFixture(envelope(1), false, false, true, true);
  const result = await commitJournalEnvelope(f.directory, codec(), 1, envelope(2));
  assert.equal(result.status, 'commit_uncertain');
  assert.equal(f.published, true);
  assert.equal(f.released, 1);
  assert.equal(JSON.parse(new TextDecoder().decode(f.current!)).revision, 2);
});


test('descriptor journal transaction keeps post-publication lock-release failure commit-uncertain', async () => {
  const f = journalFixture(envelope(1), false, true);
  const result = await commitJournalEnvelope(f.directory, codec(), 1, envelope(2));
  assert.equal(result.status, 'commit_uncertain');
  assert.equal(f.published, true);
  assert.equal(f.released, 1);
});

function task(): OwnerApprovalTaskSnapshot {
  return {
    task_id: 'task-1', idempotency_key: 'task-key', task_type: 'test',
    payload_digest: 'a'.repeat(64), status: 'blocked', attempt: 0, max_attempts: 3,
    revision: 7, created_at: '2026-12-17T00:00:00.000Z', updated_at: '2026-12-17T00:00:00.000Z',
    lease: null, checkpoint: null, owner_approval_required: true, owner_approval_reference: null,
  };
}
function ownerFixture(overrides: { session?: boolean; stepUp?: boolean; currentOwner?: boolean; txOwnerCurrent?: boolean; commit?: 'committed' | 'conflict' } = {}) {
  const t = task();
  let committed: OwnerApprovalRecord | null = null;
  const authority: OwnerApprovalAuthority = {
    async verifySignedOwnerSession() {
      return overrides.session === false ? null : { subjectId: 'owner-1', sessionId: 'session-1', authenticationMethod: 'signed_owner_session' };
    },
    async assertCurrentOwnerRecord() { return overrides.currentOwner !== false; },
    async consumeStepUpProof(_credential, expected) {
      if (overrides.stepUp === false) return null;
      return { proofId: 'step-up-1', ...expected, scope: 'completion_task_owner_approval', expiresAt: '2027-01-01T00:00:00.000Z' };
    },
  };
  const tx: OwnerApprovalTransaction = {
    async assertOwnerAuthorityAndSessionCurrent() { return overrides.txOwnerCurrent !== false; },
    async getTask() { return t; },
    async findByIdempotencyKey() { return null; },
    async commitDecisionAtomically(input) {
      if (overrides.commit === 'conflict') return { status: 'conflict', currentRevision: t.revision };
      committed = input.approval;
      return { status: 'committed', approval: input.approval };
    },
  };
  const store: OwnerApprovalStore = { async transaction(work) { return work(tx); } };
  return { authority, store, get committed() { return committed; } };
}
const request = {
  sessionCredential: 'signed-session', stepUpCredential: 'one-use-proof',
  taskId: 'task-1', expectedRevision: 7, expectedPayloadDigest: 'a'.repeat(64),
  decision: 'approved' as const, idempotencyKey: 'approval-1',
};

test('Owner approval requires signed Owner session, current Owner record and scoped step-up proof', async () => {
  const noSession = ownerFixture({ session: false });
  assert.deepEqual(await decideCompletionTaskOwnerApproval(noSession.authority, noSession.store, request), { ok: false, status: 'unauthorized' });
  const noOwner = ownerFixture({ currentOwner: false });
  assert.deepEqual(await decideCompletionTaskOwnerApproval(noOwner.authority, noOwner.store, request), { ok: false, status: 'unauthorized' });
  const noStepUp = ownerFixture({ stepUp: false });
  assert.deepEqual(await decideCompletionTaskOwnerApproval(noStepUp.authority, noStepUp.store, request), { ok: false, status: 'unauthorized' });
});

test('Owner approval revalidates Owner entitlement and session inside the transaction', async () => {
  const f = ownerFixture({ currentOwner: true, txOwnerCurrent: false });
  const result = await decideCompletionTaskOwnerApproval(f.authority, f.store, request);
  assert.deepEqual(result, { ok: false, status: 'unauthorized' });
  assert.equal(f.committed, null);
});

test('Owner approval atomically supplies decision, task CAS, event and audit outbox to store', async () => {
  const f = ownerFixture();
  const result = await decideCompletionTaskOwnerApproval(f.authority, f.store, request);
  assert.equal(result.ok, true);
  assert.ok(f.committed);
  if (!result.ok || !f.committed) throw new Error('Expected committed Owner approval');
  assert.equal(result.approval.actorId, 'owner-1');
  assert.equal(result.approval.actorSessionId, 'session-1');
  assert.equal(result.approval.taskRevision, 7);
});

test('Owner approval maps CAS conflicts and never accepts request-supplied actor identity', async () => {
  const f = ownerFixture({ commit: 'conflict' });
  const result = await decideCompletionTaskOwnerApproval(f.authority, f.store, { ...request, actorId: 'attacker' } as typeof request);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('Expected conflict');
  assert.equal(result.status, 'conflict');
});
