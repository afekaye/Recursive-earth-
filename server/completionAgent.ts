/**
 * Pure lifecycle rules and persistence contract for the Recursive Earth completion agent.
 * This module performs no I/O, starts no background worker, and grants no authority.
 */
export type CompletionTaskStatus = 'queued' | 'leased' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';

export interface CompletionLease {
  owner: string;
  token: string;
  acquired_at: string;
  expires_at: string;
}

export interface CompletionCheckpoint {
  sequence: number;
  state_digest: string;
  created_at: string;
}

export interface CompletionTask {
  task_id: string;
  idempotency_key: string;
  task_type: string;
  payload_digest: string;
  status: CompletionTaskStatus;
  attempt: number;
  max_attempts: number;
  revision: number;
  created_at: string;
  updated_at: string;
  lease: CompletionLease | null;
  checkpoint: CompletionCheckpoint | null;
  owner_approval_required: boolean;
  owner_approval_reference: string | null;
}

export interface CompletionOwnerApprovalVerification {
  approval_reference: string;
  actor_id: string;
  session_reference: string;
  step_up_reference: string;
  policy_version: string;
  task_id: string;
  task_type: string;
  payload_digest: string;
  task_revision: number;
  action: 'approve';
  verified_at: string;
}

/**
 * Development-adapter verifier contract: verification MUST be read-only and non-consuming.
 * It may authenticate and inspect the proof, but MUST NOT burn, revoke, reserve, or otherwise
 * irreversibly consume the one-use step-up credential. The journal's atomic snapshot commit
 * consumes the returned step_up_reference. A production verifier must instead coordinate
 * challenge consumption and task/audit persistence in one authoritative transaction; this
 * file-backed adapter cannot provide cross-system atomicity.
 */
export type CompletionOwnerApprovalVerifier = (
  proof: unknown,
  task: CompletionTask,
) => Promise<CompletionOwnerApprovalVerification | null>;

export interface CompletionTaskEvent {
  event_id: string;
  task_id: string;
  task_revision: number;
  event_type: 'created' | 'leased' | 'lease_renewed' | 'checkpoint_saved' | 'owner_approved' | 'succeeded' | 'failed';
  actor: string;
  occurred_at: string;
  details_digest: string;
}

/**
 * A future durable adapter MUST implement each commit as one atomic transaction:
 * compare expectedRevision, persist the new task, and append the event together.
 * Implementations must enforce a unique idempotency_key and never silently overwrite.
 */
export interface CompletionAgentStore {
  getTask(taskId: string): Promise<CompletionTask | null>;
  getByIdempotencyKey(key: string): Promise<CompletionTask | null>;
  listRunnable(limit: number): Promise<CompletionTask[]>;
  createIfAbsent(task: CompletionTask, event: CompletionTaskEvent): Promise<'created' | 'duplicate'>;
  commit(
    taskId: string,
    expectedRevision: number,
    next: CompletionTask,
    event: CompletionTaskEvent
  ): Promise<'committed' | 'conflict'>;
}

/**
 * Shared exact-identity validator. It rejects malformed UTF-16 and boundary
 * whitespace/control characters but never rewrites, normalizes or case-folds.
 * Bounds are measured in UTF-16 code units and UTF-8 bytes.
 */
export function assertCompletionIdentifier(
  value: unknown,
  field: string,
  maxCodeUnits: number
): asserts value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maxCodeUnits ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${field} must be a bounded non-empty identifier without boundary whitespace or control characters`);
  }
  let utf8Bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error(`${field} contains an unpaired UTF-16 surrogate`);
      utf8Bytes += 4;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error(`${field} contains an unpaired UTF-16 surrogate`);
    } else if (code <= 0x7f) utf8Bytes += 1;
    else if (code <= 0x7ff) utf8Bytes += 2;
    else utf8Bytes += 3;
    if (utf8Bytes > maxCodeUnits * 3) throw new Error(`${field} exceeds its UTF-8 byte limit`);
  }
}

const DIGEST = /^[a-f0-9]{64}$/i;
const MAX_LEASE_MS = 15 * 60 * 1000;

function timestamp(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${field} timestamp`);
  return parsed;
}

function validLeaseDuration(leaseMs: number): void {
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > MAX_LEASE_MS) {
    throw new Error('Lease duration must be between 1 second and 15 minutes');
  }
}

export function assertCompletionTaskInvariant(task: CompletionTask): void {
  const statuses: CompletionTaskStatus[] = ['queued', 'leased', 'blocked', 'succeeded', 'failed', 'cancelled'];
  if (!task || !statuses.includes(task.status)) throw new Error('Task status is invalid');
  assertCompletionIdentifier(task.task_id, 'task_id', 256);
  assertCompletionIdentifier(task.idempotency_key, 'idempotency_key', 256);
  assertCompletionIdentifier(task.task_type, 'task_type', 128);
  if (!DIGEST.test(task.payload_digest)) throw new Error('Payload digest must be a SHA-256 hex digest');
  if (!Number.isInteger(task.attempt) || task.attempt < 0) throw new Error('Attempt must be a non-negative integer');
  if (!Number.isInteger(task.max_attempts) || task.max_attempts < 1 || task.attempt > task.max_attempts) {
    throw new Error('Task attempt limit is invalid');
  }
  if (!Number.isInteger(task.revision) || task.revision < 0) throw new Error('Task revision must be non-negative');
  timestamp(task.created_at, 'created_at');
  timestamp(task.updated_at, 'updated_at');
  if ((task.status === 'leased') !== (task.lease !== null)) {
    throw new Error('Only leased tasks may carry a lease, and every leased task must carry one');
  }
  if (task.lease) {
    if (!task.lease.owner || !task.lease.token) throw new Error('Lease owner and token are required');
    timestamp(task.lease.acquired_at, 'lease.acquired_at');
    if (timestamp(task.lease.expires_at, 'lease.expires_at') <= timestamp(task.lease.acquired_at, 'lease.acquired_at')) {
      throw new Error('Lease expiry must follow acquisition');
    }
  }
  if (task.checkpoint) {
    if (!Number.isInteger(task.checkpoint.sequence) || task.checkpoint.sequence < 1 ||
        !DIGEST.test(task.checkpoint.state_digest)) {
      throw new Error('Checkpoint sequence or digest is invalid');
    }
    timestamp(task.checkpoint.created_at, 'checkpoint.created_at');
  }
  if (task.status === 'succeeded' && !task.checkpoint) {
    throw new Error('A succeeded task must have a durable checkpoint');
  }
  if (typeof task.owner_approval_required !== 'boolean' ||
      !(task.owner_approval_reference === null ||
        (typeof task.owner_approval_reference === 'string' && task.owner_approval_reference.trim().length > 0))) {
    throw new Error('Owner approval fields are invalid');
  }
  if (task.owner_approval_required && !task.owner_approval_reference && task.status === 'succeeded') {
    throw new Error('A task requiring Owner approval cannot succeed without an approval reference');
  }
}

function assertActiveLease(task: CompletionTask, owner: string, token: string, now: string): void {
  assertCompletionTaskInvariant(task);
  if (task.status !== 'leased' || !task.lease) throw new Error('Task has no active lease');
  if (task.lease.owner !== owner || task.lease.token !== token) throw new Error('Lease ownership mismatch');
  if (timestamp(task.lease.expires_at, 'lease.expires_at') <= timestamp(now, 'now')) throw new Error('Lease has expired');
}

export function claimCompletionTask(
  task: CompletionTask,
  owner: string,
  token: string,
  now: string,
  leaseMs: number
): CompletionTask {
  assertCompletionTaskInvariant(task);
  validLeaseDuration(leaseMs);
  if (!owner.trim() || !token.trim()) throw new Error('Lease owner and token are required');
  const eligible = task.status === 'queued' ||
    (task.status === 'leased' && task.lease !== null &&
      timestamp(task.lease.expires_at, 'lease.expires_at') <= timestamp(now, 'now'));
  if (!eligible) throw new Error('Task is not claimable');
  if (task.attempt >= task.max_attempts) throw new Error('Task retry limit has been reached');
  return {
    ...task,
    status: 'leased',
    attempt: task.attempt + 1,
    revision: task.revision + 1,
    updated_at: now,
    lease: { owner, token, acquired_at: now, expires_at: new Date(timestamp(now, 'now') + leaseMs).toISOString() },
  };
}

export function renewCompletionLease(
  task: CompletionTask,
  owner: string,
  token: string,
  now: string,
  leaseMs: number
): CompletionTask {
  assertActiveLease(task, owner, token, now);
  validLeaseDuration(leaseMs);
  return {
    ...task,
    revision: task.revision + 1,
    updated_at: now,
    lease: { ...task.lease!, expires_at: new Date(timestamp(now, 'now') + leaseMs).toISOString() },
  };
}

export function saveCompletionCheckpoint(
  task: CompletionTask,
  owner: string,
  token: string,
  sequence: number,
  stateDigest: string,
  now: string
): CompletionTask {
  assertActiveLease(task, owner, token, now);
  if (!Number.isInteger(sequence) || sequence !== (task.checkpoint?.sequence ?? 0) + 1) {
    throw new Error('Checkpoint sequence must advance exactly once');
  }
  if (!DIGEST.test(stateDigest)) throw new Error('Checkpoint digest must be a SHA-256 hex digest');
  return {
    ...task,
    revision: task.revision + 1,
    updated_at: now,
    checkpoint: { sequence, state_digest: stateDigest, created_at: now },
  };
}

/**
 * Complete a task using only the approval reference already persisted on the task.
 * A worker cannot supply or manufacture Owner approval through this transition.
 * The only code allowed to set owner_approval_reference is a separately authenticated
 * Owner-approval path, which must verify the Owner session and atomically append its audit event.
 */
export function finishCompletionTask(
  task: CompletionTask,
  owner: string,
  token: string,
  now: string
): CompletionTask {
  assertActiveLease(task, owner, token, now);
  if (!task.checkpoint) throw new Error('A task requires a durable checkpoint before success');
  if (task.owner_approval_required && !task.owner_approval_reference) {
    throw new Error('Owner approval is required');
  }
  return {
    ...task,
    status: 'succeeded',
    revision: task.revision + 1,
    updated_at: now,
    lease: null,
  };
}

export function failCompletionTask(
  task: CompletionTask,
  owner: string,
  token: string,
  now: string
): CompletionTask {
  assertActiveLease(task, owner, token, now);
  return { ...task, status: 'failed', revision: task.revision + 1, updated_at: now, lease: null };
}
