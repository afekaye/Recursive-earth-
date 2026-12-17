/**
 * Separately authenticated Owner approval command boundary.
 *
 * Workers cannot construct an approval principal or mutate approval fields. The caller
 * supplies credentials, never an actor/role/session/approval identity. The store adapter
 * must commit decision, task CAS, event and audit outbox in one authoritative transaction.
 */
export interface OwnerApprovalTaskSnapshot {
  task_id: string;
  revision: number;
  payload_digest: string;
  status: 'queued' | 'leased' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';
  updated_at: string;
  owner_approval_required: boolean;
  owner_approval_reference: string | null;
  [field: string]: unknown;
}

export type OwnerDecision = 'approved' | 'rejected' | 'revoked';
export interface VerifiedOwnerSession {
  readonly subjectId: string;
  readonly sessionId: string;
  readonly authenticationMethod: 'signed_owner_session';
}
export interface VerifiedStepUp {
  readonly proofId: string;
  readonly subjectId: string;
  readonly sessionId: string;
  readonly scope: 'completion_task_owner_approval';
  readonly taskId: string;
  readonly taskRevision: number;
  readonly payloadDigest: string;
  readonly action: OwnerDecision;
  readonly expiresAt: string;
}
export interface OwnerApprovalAuthority {
  verifySignedOwnerSession(sessionCredential: string): Promise<VerifiedOwnerSession | null>;
  assertCurrentOwnerRecord(subjectId: string): Promise<boolean>;
  consumeStepUpProof(proofCredential: string, expected: {
    subjectId: string; sessionId: string; taskId: string; taskRevision: number;
    payloadDigest: string; action: OwnerDecision;
  }): Promise<VerifiedStepUp | null>;
}
export interface OwnerApprovalRecord {
  approvalId: string;
  taskId: string;
  taskRevision: number;
  payloadDigest: string;
  decision: OwnerDecision;
  actorId: string;
  actorSessionId: string;
  stepUpProofId: string;
  idempotencyKey: string;
  createdAt: string;
}
export interface OwnerApprovalEvent {
  eventId: string;
  taskId: string;
  taskRevision: number;
  type: 'owner_approval_decided';
  actorId: string;
  approvalId: string;
  createdAt: string;
}
export interface OwnerApprovalAuditOutbox {
  auditId: string;
  action: 'completion.owner_approval';
  actorId: string;
  sessionId: string;
  taskId: string;
  approvalId: string;
  decision: OwnerDecision;
  payloadDigest: string;
  createdAt: string;
}
export type OwnerApprovalCommit =
  | { status: 'committed'; approval: OwnerApprovalRecord }
  | { status: 'duplicate'; approval: OwnerApprovalRecord }
  | { status: 'conflict'; currentRevision: number }
  | { status: 'commit_uncertain'; idempotencyKey: string };
export interface OwnerApprovalTransaction {
  /** Execute all callbacks below in ONE DB transaction or one proven atomic journal commit. */
  /** Revalidate current Owner entitlement AND session non-revocation inside the same authoritative transaction. */
  assertOwnerAuthorityAndSessionCurrent(subjectId: string, sessionId: string): Promise<boolean>;
  getTask(taskId: string): Promise<OwnerApprovalTaskSnapshot | null>;
  findByIdempotencyKey(key: string): Promise<OwnerApprovalRecord | null>;
  commitDecisionAtomically(input: {
    expectedRevision: number;
    nextTask: OwnerApprovalTaskSnapshot;
    approval: OwnerApprovalRecord;
    event: OwnerApprovalEvent;
    auditOutbox: OwnerApprovalAuditOutbox;
  }): Promise<OwnerApprovalCommit>;
}
export interface OwnerApprovalStore {
  transaction<T>(work: (tx: OwnerApprovalTransaction) => Promise<T>): Promise<T>;
}
export interface OwnerApprovalRequest {
  sessionCredential: string;
  stepUpCredential: string;
  taskId: string;
  expectedRevision: number;
  expectedPayloadDigest: string;
  decision: OwnerDecision;
  idempotencyKey: string;
}
export type OwnerApprovalResult =
  | { ok: true; status: 'committed' | 'duplicate'; approval: OwnerApprovalRecord }
  | { ok: false; status: 'unauthorized' | 'invalid' | 'conflict' | 'commit_uncertain'; currentRevision?: number };

const DIGEST = /^[a-f0-9]{64}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
function validRequest(input: OwnerApprovalRequest): boolean {
  return !!input && typeof input.sessionCredential === 'string' && input.sessionCredential.length > 0 &&
    typeof input.stepUpCredential === 'string' && input.stepUpCredential.length > 0 &&
    IDENTIFIER.test(input.taskId) && IDENTIFIER.test(input.idempotencyKey) &&
    Number.isSafeInteger(input.expectedRevision) && input.expectedRevision >= 0 &&
    DIGEST.test(input.expectedPayloadDigest) &&
    ['approved', 'rejected', 'revoked'].includes(input.decision);
}

export async function decideCompletionTaskOwnerApproval(
  authority: OwnerApprovalAuthority,
  store: OwnerApprovalStore,
  input: OwnerApprovalRequest,
  now = new Date().toISOString(),
): Promise<OwnerApprovalResult> {
  if (!validRequest(input)) return { ok: false, status: 'invalid' };
  const session = await authority.verifySignedOwnerSession(input.sessionCredential);
  if (!session || session.authenticationMethod !== 'signed_owner_session' ||
      !session.subjectId || !session.sessionId ||
      !(await authority.assertCurrentOwnerRecord(session.subjectId))) {
    return { ok: false, status: 'unauthorized' };
  }
  const stepUp = await authority.consumeStepUpProof(input.stepUpCredential, {
    subjectId: session.subjectId, sessionId: session.sessionId, taskId: input.taskId,
    taskRevision: input.expectedRevision, payloadDigest: input.expectedPayloadDigest, action: input.decision,
  });
  if (!stepUp || stepUp.subjectId !== session.subjectId || stepUp.sessionId !== session.sessionId ||
      stepUp.scope !== 'completion_task_owner_approval' || stepUp.taskId !== input.taskId ||
      stepUp.taskRevision !== input.expectedRevision || stepUp.payloadDigest !== input.expectedPayloadDigest ||
      stepUp.action !== input.decision || !Number.isFinite(Date.parse(stepUp.expiresAt)) ||
      Date.parse(stepUp.expiresAt) <= Date.parse(now)) {
    return { ok: false, status: 'unauthorized' };
  }

  try {
    return await store.transaction(async tx => {
      if (!(await tx.assertOwnerAuthorityAndSessionCurrent(session.subjectId, session.sessionId))) {
        return { ok: false, status: 'unauthorized' } as const;
      }
      const duplicate = await tx.findByIdempotencyKey(input.idempotencyKey);
      if (duplicate) {
        if (duplicate.taskId === input.taskId && duplicate.taskRevision === input.expectedRevision &&
            duplicate.payloadDigest === input.expectedPayloadDigest && duplicate.decision === input.decision &&
            duplicate.actorId === session.subjectId) return { ok: true, status: 'duplicate', approval: duplicate } as const;
        return { ok: false, status: 'conflict' } as const;
      }
      const task = await tx.getTask(input.taskId);
      if (!task) return { ok: false, status: 'conflict' } as const;
      if (task.revision !== input.expectedRevision || task.payload_digest !== input.expectedPayloadDigest ||
          !task.owner_approval_required) {
        return { ok: false, status: 'conflict' } as const;
      }
      const approvalId = `owner-approval:${input.idempotencyKey}`;
      const approval: OwnerApprovalRecord = {
        approvalId, taskId: task.task_id, taskRevision: task.revision,
        payloadDigest: task.payload_digest, decision: input.decision,
        actorId: session.subjectId, actorSessionId: session.sessionId,
        stepUpProofId: stepUp.proofId, idempotencyKey: input.idempotencyKey, createdAt: now,
      };
      const nextTask: OwnerApprovalTaskSnapshot = {
        ...task, revision: task.revision + 1, updated_at: now,
        owner_approval_reference: input.decision === 'approved' ? approvalId : null,
        // A rejection/revocation leaves the task blocked; workers cannot override this field.
        status: input.decision === 'approved' ? task.status : 'blocked',
      };
      const event: OwnerApprovalEvent = {
        eventId: `owner-approval-event:${input.idempotencyKey}`, taskId: task.task_id,
        taskRevision: nextTask.revision, type: 'owner_approval_decided',
        actorId: session.subjectId, approvalId, createdAt: now,
      };
      const auditOutbox: OwnerApprovalAuditOutbox = {
        auditId: `owner-approval-audit:${input.idempotencyKey}`, action: 'completion.owner_approval',
        actorId: session.subjectId, sessionId: session.sessionId, taskId: task.task_id,
        approvalId, decision: input.decision, payloadDigest: task.payload_digest, createdAt: now,
      };
      const result = await tx.commitDecisionAtomically({
        expectedRevision: task.revision, nextTask, approval, event, auditOutbox,
      });
      if (result.status === 'committed' || result.status === 'duplicate') {
        return { ok: true, status: result.status, approval: result.approval } as const;
      }
      if (result.status === 'commit_uncertain') return { ok: false, status: 'commit_uncertain' } as const;
      return { ok: false, status: 'conflict', currentRevision: result.currentRevision } as const;
    });
  } catch {
    // A thrown adapter error is not proof that the transaction did not commit.
    return { ok: false, status: 'commit_uncertain' };
  }
}
