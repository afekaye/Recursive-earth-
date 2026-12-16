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

export interface CompletionTaskEvent {
  event_id: string;
  task_id: string;
  task_revision: number;
  event_type: 'created' | 'leased' | 'lease_renewed' | 'checkpoint_saved' | 'succeeded' | 'failed';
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
  if (!task.task_id || !task.idempotency_key || !task.task_type) throw new Error('Task identity fields are required');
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
    if (timestamp(task.lease.expires_at, 'lease.expires_at') <= timestamp(task.lease.acquired_at, 'lease.acquired_at')) {
      throw new Error('Lease expiry must follow acquisition');
    }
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
