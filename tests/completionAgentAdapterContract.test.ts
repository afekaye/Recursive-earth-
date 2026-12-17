import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import canonicalizeOracle from './fixtures/canonicalize-5.1.0.js';
import { assertCompletionTaskInvariant, type CompletionTask, type CompletionTaskEvent } from '../server/completionAgent';
import {
  type AdapterCommitReceipt,
  type AdapterMutationOutcome,
  type CompletionAgentTransactionalAdapter,
  type CreateTaskTransaction,
  type CommitTaskTransitionTransaction,
  assertNoDuplicateJsonMemberNames,
  decodeStrictJsonUtf8,
  validateRawJsonBytes,
} from '../server/completionAgentAdapterContract';

function assertUnicodeScalarString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('Unpaired high surrogate');
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error('Unpaired low surrogate');
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') { assertUnicodeScalarString(value); return JSON.stringify(value); }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite JSON number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key === 'symbol' || (key !== 'length' &&
      (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))))
      throw new Error('Arrays must not have extra properties');
    const entries: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor) throw new Error('Sparse arrays are not valid JSON data');
      if (!('value' in descriptor) || !descriptor.enumerable) {
        throw new Error('JSON arrays must contain enumerable data elements only');
      }
      entries.push(canonicalJson(descriptor.value));
    }
    return '[' + entries.join(',') + ']';
  }
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const prototype = Object.getPrototypeOf(object);
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Only plain JSON objects are accepted');
    const ownKeys = Reflect.ownKeys(object);
    if (ownKeys.some((key) => typeof key === 'symbol')) throw new Error('Symbol keys are not valid JSON data');
    const keys = ownKeys as string[];
    for (const key of keys) {
      assertUnicodeScalarString(key);
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
        throw new Error('JSON objects must contain enumerable data properties only');
      }
    }
    keys.sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(object[key])).join(',') + '}';
  }
  throw new Error('Value is not JSON-compatible');
}
function requestDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

const digest = 'd'.repeat(64);
const base: CompletionTask = {
  task_id: 'adapter-contract-task',
  idempotency_key: 'adapter-contract-create',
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

function makeEvent(task: CompletionTask, eventId: string): CompletionTaskEvent {
  return {
    event_id: eventId,
    task_id: task.task_id,
    task_revision: task.revision,
    event_type: task.revision === 0 ? 'created' : 'leased',
    actor: 'contract-test',
    occurred_at: task.updated_at,
    details_digest: digest,
  };
}

/**
 * Test-only executable reference model. It is intentionally volatile and makes
 * no filesystem, database, cross-process, durability or production guarantees.
 */
class MemoryReferenceAdapter implements CompletionAgentTransactionalAdapter {
  private tasks = new Map<string, CompletionTask>();
  private events = new Map<string, CompletionTaskEvent[]>();
  private eventIds = new Set<string>();
  private idempotency = new Map<string, { requestDigest: string; receipt: AdapterCommitReceipt }>();
  private transactions = new Map<string, AdapterCommitReceipt>();
  failNextBeforeCommit = false;
  loseNextAcknowledgement = false;
  private transactionSequence = 0;
  private mutationTail: Promise<void> = Promise.resolve();

  private receipt(task: CompletionTask, events: CompletionTaskEvent[]): AdapterCommitReceipt {
    const transaction_id = `memory-tx-${++this.transactionSequence}`;
    const eventIds = events.map((event) => event.event_id);
    const taskDigest = createHash('sha256').update(canonicalJson(task), 'utf8').digest('hex');
    const eventDigest = createHash('sha256').update(canonicalJson(events), 'utf8').digest('hex');
    const result = {
      transaction_id,
      resulting_revision: task.revision,
      read_back: {
        task_id: task.task_id,
        task_revision: task.revision,
        task_digest: taskDigest,
        event_ids: eventIds,
        event_digest: eventDigest,
      },
    };
    this.transactions.set(transaction_id, result);
    return result;
  }

  private async apply(
    task: CompletionTask,
    event: CompletionTaskEvent,
    key: string,
    requestDigest: string,
    expectedRevision: number | null,
    enforceApprovalImmutability = false
  ): Promise<AdapterMutationOutcome> {
    // Serialize the reference model's mutation boundary so overlapping calls
    // observe one completed idempotency/CAS decision at a time.
    const previous = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await this.applyExclusive(task, event, key, requestDigest, expectedRevision, enforceApprovalImmutability);
    } finally {
      release();
    }
  }

  private async applyExclusive(
    task: CompletionTask,
    event: CompletionTaskEvent,
    key: string,
    requestDigest: string,
    expectedRevision: number | null,
    enforceApprovalImmutability: boolean
  ): Promise<AdapterMutationOutcome> {
    if (typeof key !== 'string' || !key.trim() || key.length > 256) {
      return { status: 'failed_before_commit', error_code: 'INVALID_IDEMPOTENCY_KEY' };
    }
    try {
      assertCompletionTaskInvariant(task);
    } catch {
      return { status: 'failed_before_commit', error_code: 'INVALID_TASK_INVARIANT' };
    }
    if (!event.event_id.trim() || event.event_id.length > 256 ||
        !event.task_id.trim() || event.task_id.length > 256 ||
        !event.actor.trim() || event.actor.length > 128 ||
        event.task_id !== task.task_id || event.task_revision !== task.revision ||
        !['created', 'leased', 'lease_renewed', 'checkpoint_saved', 'succeeded', 'failed'].includes(event.event_type) ||
        !Number.isFinite(Date.parse(event.occurred_at)) || !/^[a-f0-9]{64}$/i.test(event.details_digest)) {
      return { status: 'failed_before_commit', error_code: 'INVALID_EVENT' };
    }
    const prior = this.idempotency.get(key);
    if (prior) {
      if (prior.requestDigest !== requestDigest || prior.receipt.read_back.task_id !== task.task_id) {
        return { status: 'conflict', expected_revision: expectedRevision ?? 0,
          observed_revision: this.tasks.get(task.task_id)?.revision ?? null };
      }
      return { status: 'committed', receipt: prior.receipt };
    }
    if (this.eventIds.has(event.event_id)) {
      return { status: 'conflict', expected_revision: expectedRevision ?? 0,
        observed_revision: this.tasks.get(task.task_id)?.revision ?? null };
    }
    const current = this.tasks.get(task.task_id);
    if (expectedRevision === null ? current !== undefined :
      current === undefined || current.revision !== expectedRevision) {
      return { status: 'conflict', expected_revision: expectedRevision ?? -1,
        observed_revision: current?.revision ?? null };
    }
    if (enforceApprovalImmutability && current &&
        (task.owner_approval_required !== current.owner_approval_required ||
         task.owner_approval_reference !== current.owner_approval_reference)) {
      return { status: 'failed_before_commit', error_code: 'OWNER_APPROVAL_FIELDS_IMMUTABLE' };
    }
    if (this.failNextBeforeCommit) {
      this.failNextBeforeCommit = false;
      return { status: 'failed_before_commit', error_code: 'INJECTED_PRE_COMMIT_FAILURE' };
    }
    const nextEvents = [...(this.events.get(task.task_id) ?? []), event];
    // These in-memory writes model one atomic transaction; they are not a durability
    // or concurrency proof. Derive the receipt only from post-write read-back.
    this.tasks.set(task.task_id, structuredClone(task));
    this.events.set(task.task_id, structuredClone(nextEvents));
    this.eventIds.add(event.event_id);
    const persistedTask = await this.readTask(task.task_id);
    const persistedEvents = await this.readTaskEvents(task.task_id);
    if (!persistedTask) throw new Error('Committed task missing from reference read-back');
    const receipt = this.receipt(persistedTask, persistedEvents);
    this.idempotency.set(key, { requestDigest, receipt });
    if (this.loseNextAcknowledgement) {
      this.loseNextAcknowledgement = false;
      return { status: 'commit_uncertain', transaction_id: receipt.transaction_id, idempotency_key: key };
    }
    return { status: 'committed', receipt };
  }

  createTask(command: CreateTaskTransaction): Promise<AdapterMutationOutcome> {
    if (command.task.revision !== 0 || command.event.task_revision !== 0 ||
        command.event.event_type !== 'created' || command.event.task_id !== command.task.task_id ||
        command.task.idempotency_key !== command.idempotency_key) {
      return Promise.resolve({ status: 'failed_before_commit', error_code: 'INVALID_CREATE_COMMAND' });
    }
    const expectedDigest = requestDigest({ operation: 'createTask', idempotency_key: command.idempotency_key,
      task: command.task, event: command.event });
    if (command.request_digest !== expectedDigest) {
      return Promise.resolve({ status: 'failed_before_commit', error_code: 'REQUEST_DIGEST_MISMATCH' });
    }
    return this.apply(command.task, command.event, command.idempotency_key, command.request_digest, null);
  }

  commitTaskTransition(command: CommitTaskTransitionTransaction): Promise<AdapterMutationOutcome> {
    if (command.next_task.task_id !== command.task_id ||
        command.next_task.revision !== command.expected_revision + 1 ||
        command.event.task_id !== command.task_id ||
        command.event.task_revision !== command.next_task.revision) {
      return Promise.resolve({ status: 'failed_before_commit', error_code: 'INVALID_TRANSITION_COMMAND' });
    }
    const expectedDigest = requestDigest({ operation: 'commitTaskTransition', idempotency_key: command.idempotency_key,
      task_id: command.task_id, expected_revision: command.expected_revision,
      next_task: command.next_task, event: command.event });
    if (command.request_digest !== expectedDigest) {
      return Promise.resolve({ status: 'failed_before_commit', error_code: 'REQUEST_DIGEST_MISMATCH' });
    }
    return this.apply(command.next_task, command.event, command.idempotency_key,
      command.request_digest, command.expected_revision, true);
  }

  async readTask(taskId: string): Promise<CompletionTask | null> {
    const task = this.tasks.get(taskId);
    return task ? structuredClone(task) : null;
  }

  async readTaskEvents(taskId: string): Promise<CompletionTaskEvent[]> {
    return structuredClone(this.events.get(taskId) ?? []);
  }

  async reconcileTransaction(transactionId: string) {
    const receipt = this.transactions.get(transactionId);
    return receipt ? { status: 'committed' as const, receipt } :
      { status: 'not_committed' as const, transaction_id: transactionId };
  }
}

function committed(outcome: AdapterMutationOutcome): AdapterCommitReceipt {
  assert.equal(outcome.status, 'committed');
  if (outcome.status !== 'committed') throw new Error('Expected committed outcome');
  return outcome.receipt;
}

function createCommand(task = base, key = task.idempotency_key): CreateTaskTransaction {
  const event = makeEvent(task, 'adapter-created-event');
  return { task, event, idempotency_key: key,
    request_digest: requestDigest({ operation: 'createTask', idempotency_key: key, task, event }) };
}

test('canonical JSON: representative JCS number and UTF-16 key-order vectors', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
  assert.equal(canonicalJson({ numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 1e-27] }),
    '{"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27]}');
  assert.equal(canonicalJson({ '\uE000': 'bmp', '\u{1F600}': 'supplementary' }), JSON.stringify({ '😀': 'supplementary', '\uE000': 'bmp' }));
  assert.equal(canonicalJson(-0), '0');
});

test('canonical JSON: RFC 8785 Appendix B IEEE-754 number vectors', () => {
  const vectors: Array<[string, string]> = [
    ['0000000000000000', '0'],
    ['8000000000000000', '0'],
    ['0000000000000001', '5e-324'],
    ['8000000000000001', '-5e-324'],
    ['7fefffffffffffff', '1.7976931348623157e+308'],
    ['ffefffffffffffff', '-1.7976931348623157e+308'],
    ['4340000000000000', '9007199254740992'],
    ['c340000000000000', '-9007199254740992'],
    ['4430000000000000', '295147905179352830000'],
    ['44b52d02c7e14af5', '9.999999999999997e+22'],
    ['44b52d02c7e14af6', '1e+23'],
    ['44b52d02c7e14af7', '1.0000000000000001e+23'],
    ['444b1ae4d6e2ef4e', '999999999999999700000'],
    ['444b1ae4d6e2ef4f', '999999999999999900000'],
    ['444b1ae4d6e2ef50', '1e+21'],
    ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
    ['3eb0c6f7a0b5ed8d', '0.000001'],
    ['41b3de4355555555', '333333333.3333333'],
    ['becbf647612f3696', '-0.0000033333333333333333'],
    ['43143ff3c1cb0959', '1424953923781206.2'],
  ];
  for (const [hex, expected] of vectors) {
    const number = Buffer.from(hex, 'hex').readDoubleBE(0);
    assert.equal(canonicalJson(number), expected, `IEEE-754 vector ${hex}`);
  }
  for (const hex of ['7fffffffffffffff', '7ff0000000000000', 'fff0000000000000']) {
    assert.throws(() => canonicalJson(Buffer.from(hex, 'hex').readDoubleBE(0)));
  }
});

test('canonical JSON: rejects lone surrogates, sparse arrays, symbols and non-JSON values', () => {
  assert.throws(() => canonicalJson('\uD800'));
  assert.throws(() => canonicalJson('\uDC00'));
  assert.throws(() => canonicalJson(new Array(1)));
  assert.throws(() => canonicalJson({ [Symbol('hidden')]: 1 }));
  assert.throws(() => canonicalJson({ value: undefined }));
  assert.throws(() => canonicalJson({ value: Number.NaN }));
  const hiddenObjectProperty = Object.defineProperty({}, 'hidden', { value: 1, enumerable: false });
  assert.throws(() => canonicalJson(hiddenObjectProperty));
  const accessorObjectProperty = Object.defineProperty({}, 'value', { get: () => 1, enumerable: true });
  assert.throws(() => canonicalJson(accessorObjectProperty));
  const hiddenArrayElement = Object.defineProperty([1], '0', { value: 1, enumerable: false });
  assert.throws(() => canonicalJson(hiddenArrayElement));
  const accessorArrayElement = Object.defineProperty([1], '0', { get: () => 1, enumerable: true });
  assert.throws(() => canonicalJson(accessorArrayElement));
});
test('contract: task, event and idempotency record commit together and replay idempotently', async () => {
  const adapter = new MemoryReferenceAdapter();
  const command = createCommand();
  const first = committed(await adapter.createTask(command));
  const replay = committed(await adapter.createTask(command));
  assert.equal(replay.transaction_id, first.transaction_id);
  assert.deepEqual(await adapter.readTask(base.task_id), base);
  assert.deepEqual((await adapter.readTaskEvents(base.task_id)).map((event) => event.event_id),
    ['adapter-created-event']);
});

test('contract: read-back receipt digests cover the complete task and event history', async () => {
  const adapter = new MemoryReferenceAdapter();
  const receipt = committed(await adapter.createTask(createCommand()));
  const persistedTask = await adapter.readTask(base.task_id);
  const persistedEvents = await adapter.readTaskEvents(base.task_id);
  assert.ok(persistedTask);
  assert.equal(receipt.read_back.task_digest, createHash('sha256').update(canonicalJson(persistedTask), 'utf8').digest('hex'));
  assert.equal(receipt.read_back.event_digest, createHash('sha256').update(canonicalJson(persistedEvents), 'utf8').digest('hex'));
  assert.deepEqual(receipt.read_back.event_ids, persistedEvents.map((event) => event.event_id));
});
test('contract: same idempotency key with a different digest conflicts without mutation', async () => {
  const adapter = new MemoryReferenceAdapter();
  await adapter.createTask(createCommand());
  const altered = createCommand({ ...base, payload_digest: 'e'.repeat(64) }, base.idempotency_key);
  const outcome = await adapter.createTask(altered);
  assert.equal(outcome.status, 'conflict');
  assert.equal((await adapter.readTaskEvents(base.task_id)).length, 1);
});

test('contract: an idempotency key cannot replay a receipt for a different task', async () => {
  const adapter = new MemoryReferenceAdapter();
  await adapter.createTask(createCommand());
  const otherTask = { ...base, task_id: 'adapter-contract-other-task' };
  const outcome = await adapter.createTask(createCommand(otherTask, base.idempotency_key));
  assert.equal(outcome.status, 'conflict');
  assert.equal(await adapter.readTask(otherTask.task_id), null);
  assert.deepEqual(await adapter.readTaskEvents(otherTask.task_id), []);
});

test('contract: create idempotency key must match the task identity key', async () => {
  const adapter = new MemoryReferenceAdapter();
  const outcome = await adapter.createTask(createCommand(base, 'different-key'));
  assert.deepEqual(outcome, { status: 'failed_before_commit', error_code: 'INVALID_CREATE_COMMAND' });
  assert.equal(await adapter.readTask(base.task_id), null);
});

test('contract: duplicate event IDs conflict across tasks without mutation', async () => {
  const adapter = new MemoryReferenceAdapter();
  await adapter.createTask(createCommand());
  const otherKey = 'adapter-other-create';
  const otherTask = { ...base, task_id: 'adapter-contract-event-collision', idempotency_key: otherKey };
  const duplicateEvent = { ...makeEvent(otherTask, 'adapter-created-event'), task_id: otherTask.task_id };
  const outcome = await adapter.createTask({ task: otherTask, event: duplicateEvent,
    idempotency_key: otherKey,
    request_digest: requestDigest({ operation: 'createTask', idempotency_key: otherKey,
      task: otherTask, event: duplicateEvent }) });
  assert.equal(outcome.status, 'conflict');
  assert.equal(await adapter.readTask(otherTask.task_id), null);
  assert.deepEqual(await adapter.readTaskEvents(otherTask.task_id), []);
});

test('contract: invalid task invariants and event fields fail without mutation', async () => {
  const adapter = new MemoryReferenceAdapter();
  const invalidTask = { ...base, payload_digest: 'not-a-digest' };
  const invalidTaskOutcome = await adapter.createTask(createCommand(invalidTask));
  assert.deepEqual(invalidTaskOutcome, { status: 'failed_before_commit', error_code: 'INVALID_TASK_INVARIANT' });
  const invalidEvent = { ...makeEvent(base, 'invalid-event'), details_digest: 'bad' };
  const invalidKey = base.idempotency_key;
  const invalidEventOutcome = await adapter.createTask({ task: base, event: invalidEvent,
    idempotency_key: invalidKey,
    request_digest: requestDigest({ operation: 'createTask', idempotency_key: invalidKey,
      task: base, event: invalidEvent }) });
  assert.deepEqual(invalidEventOutcome, { status: 'failed_before_commit', error_code: 'INVALID_EVENT' });
  const malformedDigest = await adapter.createTask({ ...createCommand(), request_digest: 'bad' });
  assert.deepEqual(malformedDigest, { status: 'failed_before_commit', error_code: 'REQUEST_DIGEST_MISMATCH' });
  assert.equal(await adapter.readTask(base.task_id), null);
  assert.deepEqual(await adapter.readTaskEvents(base.task_id), []);
});

test('contract: stale compare-and-swap conflicts and leaves task/event unchanged', async () => {
  const adapter = new MemoryReferenceAdapter();
  await adapter.createTask(createCommand());
  const next = { ...base, revision: 1, updated_at: '2026-12-16T00:01:00.000Z' };
  const command: CommitTaskTransitionTransaction = {
    task_id: base.task_id, expected_revision: 0, next_task: next,
    event: makeEvent(next, 'adapter-transition-event'), idempotency_key: 'adapter-transition-1',
    request_digest: requestDigest({ operation: 'commitTaskTransition', idempotency_key: 'adapter-transition-1',
      task_id: base.task_id, expected_revision: 0, next_task: next,
      event: makeEvent(next, 'adapter-transition-event') }),
  };
  assert.equal((await adapter.commitTaskTransition(command)).status, 'committed');
  const staleTask = { ...next, revision: 1, updated_at: '2026-12-16T00:02:00.000Z' };
  const staleEvent = { ...command.event, event_id: 'adapter-stale-event', occurred_at: '2026-12-16T00:02:00.000Z' };
  const staleKey = 'adapter-transition-stale';
  const stale = await adapter.commitTaskTransition({ ...command, idempotency_key: staleKey,
    next_task: staleTask, event: staleEvent,
    request_digest: requestDigest({ operation: 'commitTaskTransition', idempotency_key: staleKey,
      task_id: base.task_id, expected_revision: 0, next_task: staleTask, event: staleEvent }) });
  assert.equal(stale.status, 'conflict');
  assert.equal((await adapter.readTask(base.task_id))?.revision, 1);
  assert.equal((await adapter.readTaskEvents(base.task_id)).length, 2);
});

test('contract: pre-commit failure has no visible task, event or idempotency side effect', async () => {
  const adapter = new MemoryReferenceAdapter();
  adapter.failNextBeforeCommit = true;
  const outcome = await adapter.createTask(createCommand());
  assert.deepEqual(outcome, { status: 'failed_before_commit', error_code: 'INJECTED_PRE_COMMIT_FAILURE' });
  assert.equal(await adapter.readTask(base.task_id), null);
  assert.deepEqual(await adapter.readTaskEvents(base.task_id), []);
  assert.equal((await adapter.createTask(createCommand())).status, 'committed');
});

test('contract: lost acknowledgement is reconciled by transaction ID before retry', async () => {
  const adapter = new MemoryReferenceAdapter();
  adapter.loseNextAcknowledgement = true;
  const outcome = await adapter.createTask(createCommand());
  assert.equal(outcome.status, 'commit_uncertain');
  if (outcome.status !== 'commit_uncertain') throw new Error('Expected uncertain commit');
  const reconciled = await adapter.reconcileTransaction(outcome.transaction_id);
  assert.equal(reconciled.status, 'committed');
  assert.equal((await adapter.readTaskEvents(base.task_id)).length, 1);
  assert.equal((await adapter.createTask(createCommand())).status, 'committed');
});


test('contract: concurrent duplicate creates commit once and return one stable receipt', async () => {
  const adapter = new MemoryReferenceAdapter();
  const command = createCommand();
  const outcomes = await Promise.all([
    adapter.createTask(command),
    adapter.createTask(command),
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ['committed', 'committed']);
  const receipts = outcomes.map(committed);
  assert.equal(receipts[0].transaction_id, receipts[1].transaction_id);
  assert.equal((await adapter.readTaskEvents(base.task_id)).length, 1);
});

test('contract: concurrent transitions at one revision allow exactly one commit', async () => {
  const adapter = new MemoryReferenceAdapter();
  await adapter.createTask(createCommand());
  const makeTransition = (suffix: string, minute: string): CommitTaskTransitionTransaction => {
    const nextTask = { ...base, revision: 1, updated_at: `2026-12-16T00:${minute}:00.000Z` };
    const event = makeEvent(nextTask, `adapter-concurrent-transition-${suffix}`);
    const key = `adapter-concurrent-transition-key-${suffix}`;
    return {
      task_id: base.task_id,
      expected_revision: 0,
      next_task: nextTask,
      event,
      idempotency_key: key,
      request_digest: requestDigest({
        operation: 'commitTaskTransition',
        idempotency_key: key,
        task_id: base.task_id,
        expected_revision: 0,
        next_task: nextTask,
        event,
      }),
    };
  };
  const outcomes = await Promise.all([
    adapter.commitTaskTransition(makeTransition('a', '01')),
    adapter.commitTaskTransition(makeTransition('b', '02')),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'committed').length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'conflict').length, 1);
  assert.equal((await adapter.readTask(base.task_id))?.revision, 1);
  assert.equal((await adapter.readTaskEvents(base.task_id)).length, 2);
});

 
test('canonical JSON: RFC 8785 section 3.2.2 primitive and string escaping vector', () => {
  const sample = {
    numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 1e-27],
    string: "€$\u000f\nA'B\"\\\\\"/",
    literals: [null, true, false],
  };
  const expectedString = JSON.stringify(sample.string);
  assert.equal(canonicalJson(sample),
    '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":' +
    expectedString + '}');
});

test('canonical JSON: RFC 8785 UTF-16 property ordering vector', () => {
  const sample = {
    '€': 'Euro Sign',
    '\r': 'Carriage Return',
    'דּ': 'Hebrew Letter Dalet With Dagesh',
    '1': 'One',
    '😀': 'Emoji: Grinning Face',
    '\u0080': 'Control',
    'ö': 'Latin Small Letter O With Diaeresis',
  };
  const expected = '{"\\r":"Carriage Return","1":"One","\u0080":"Control","ö":"Latin Small Letter O With Diaeresis","€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}';
  assert.equal(canonicalJson(sample), expected);
});

test('canonical JSON: preserves Unicode without normalization and uses ECMAScript string escapes', () => {
  const composed = '\u00e9';
  const decomposed = 'e\u0301';
  assert.notEqual(canonicalJson(composed), canonicalJson(decomposed));
  assert.equal(canonicalJson('\b\t\n\f\r\u0000\u001f'), '"\\b\\t\\n\\f\\r\\u0000\\u001f"');
  assert.equal(canonicalJson('quote" slash\\ solidus/'), '"quote\\" slash\\\\ solidus/"');
});


test('strict raw JSON guard rejects duplicate member names before JSON.parse', () => {
  assert.throws(() => assertNoDuplicateJsonMemberNames('{"role":"user","role":"owner"}'),
    /Duplicate JSON object member name/);
  assert.throws(() => assertNoDuplicateJsonMemberNames('{"nested":{"a":1,"\\u0061":2}}'),
    /Duplicate JSON object member name/);
});

test('strict raw JSON guard accepts distinct scoped names and valid JSON syntax', () => {
  assert.doesNotThrow(() => assertNoDuplicateJsonMemberNames(
    '{"outer":{"same":1},"other":{"same":2},"items":[{"q":"x"},{"q":"\\u00e9"}]}'
  ));
  assert.throws(() => assertNoDuplicateJsonMemberNames('{"x":1,}'), /Expected JSON string/);
  assert.throws(() => assertNoDuplicateJsonMemberNames('{"x":1} trailing'), /Unexpected trailing JSON content/);
});


test('canonical JSON matches independent erdtman/canonicalize 5.1.0 RFC 8785 oracle', () => {
  const vectors: unknown[] = [
    null,
    true,
    false,
    0,
    -0,
    1e-7,
    1e-6,
    1e20,
    1e21,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    333333333.33333329,
    '€$\\u000f\\nA\'B"\\\\/',
    '\\u00e9',
    'e\\u0301',
    {
      '€': 'Euro Sign',
      '\\r': 'Carriage Return',
      'דּ': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '😀': 'Emoji: Grinning Face',
      '\\u0080': 'Control',
      'ö': 'Latin Small Letter O With Diaeresis',
    },
    {
      nested: [{ z: 1, a: [true, null, 'x'] }, { '10': 10, '2': 2 }],
      punctuation: '\\b\\t\\n\\f\\r\\u0000\\u001f',
    },
  ];

  for (const vector of vectors) {
    const jsonValue = JSON.parse(JSON.stringify(vector) ?? 'null') as unknown;
    assert.equal(canonicalJson(jsonValue), canonicalizeOracle(jsonValue as object),
      `independent oracle mismatch for ${JSON.stringify(vector)}`);
  }
});


test('canonical JSON matches independent RFC 8785 oracle across 10,000 finite IEEE-754 values', () => {
  const view = new DataView(new ArrayBuffer(8));
  let state = 0x9e3779b97f4a7c15n;
  const values: number[] = [];
  while (values.length < 10_000) {
    state ^= state << 13n;
    state ^= state >> 7n;
    state ^= state << 17n;
    state = BigInt.asUintN(64, state);
    view.setBigUint64(0, state, false);
    const value = view.getFloat64(0, false);
    if (Number.isFinite(value)) values.push(value);
  }
  assert.equal(canonicalJson(values), canonicalizeOracle(values));
});

test('canonical JSON and independent RFC 8785 oracle both reject non-I-JSON values', () => {
  for (const invalid of [NaN, Infinity, -Infinity, '\ud800']) {
    assert.throws(() => canonicalJson(invalid));
    assert.throws(() => canonicalizeOracle(invalid));
  }
});


test('raw JSON: strict UTF-8 rejects malformed, truncated and overlong byte sequences', () => {
  for (const bytes of [
    Uint8Array.from([0xc3, 0x28]),
    Uint8Array.from([0xe2, 0x82]),
    Uint8Array.from([0xc0, 0xaf]),
    Uint8Array.from([0xed, 0xa0, 0x80]),
  ]) {
    assert.throws(() => decodeStrictJsonUtf8(bytes, 16), /Invalid UTF-8/);
  }
});

test('raw JSON: UTF-8 BOM is explicitly rejected and valid UTF-8 is preserved', () => {
  assert.throws(() => decodeStrictJsonUtf8(Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), 16), /BOM/);
  assert.equal(decodeStrictJsonUtf8(Buffer.from('{"label":"café"}', 'utf8'), 64), '{"label":"café"}');
});

test('raw JSON: aggregate object-member and total token budgets bound scanner work', () => {
  assert.throws(() => assertNoDuplicateJsonMemberNames('{"a":1,"b":2}', { maxMembers: 1 }), /aggregate member budget/);
  assert.throws(() => assertNoDuplicateJsonMemberNames('[1,2,3]', { maxTokens: 3 }), /token budget/);
  assert.throws(() => assertNoDuplicateJsonMemberNames('[[[0]]]', { maxDepth: 2 }), /nesting limit/);
  assert.doesNotThrow(() => assertNoDuplicateJsonMemberNames('{"a":1,"b":[2]}', {
    maxMembers: 2, maxTokens: 6, maxDepth: 4,
  }));
});

test('raw JSON: route-specific 10 MiB and 64 MiB byte caps remain independently enforceable', () => {
  const mib = 1024 * 1024;
  const globalLimit = 10 * mib;
  const previewLimit = 64 * mib;
  assert.throws(() => decodeStrictJsonUtf8(new Uint8Array(globalLimit + 1), globalLimit), /byte limit/);
  assert.throws(() => decodeStrictJsonUtf8(new Uint8Array(previewLimit + 1), previewLimit), /byte limit/);
  assert.equal(validateRawJsonBytes(Buffer.from('0'), globalLimit), '0');
  assert.equal(validateRawJsonBytes(Buffer.from('0'), previewLimit), '0');
});


test('adapter contract: worker transitions cannot set, replace or clear Owner approval fields', async () => {
  const attempts: Array<Pick<CompletionTask, 'owner_approval_required' | 'owner_approval_reference'>> = [
    { owner_approval_required: true, owner_approval_reference: 'forged-reference' },
    { owner_approval_required: true, owner_approval_reference: 'replacement-reference' },
    { owner_approval_required: false, owner_approval_reference: null },
  ];
  for (const [index, fields] of attempts.entries()) {
    const adapter = new MemoryReferenceAdapter();
    const approvedTask = {
      ...base,
      owner_approval_required: true,
      owner_approval_reference: index === 0 ? null : 'approval-original',
    };
    const create = createCommand(approvedTask, approvedTask.idempotency_key);
    assert.equal((await adapter.createTask(create)).status, 'committed');
    const nextTask = { ...approvedTask, ...fields, revision: 1, updated_at: '2026-12-16T00:01:00.000Z' };
    const event = makeEvent(nextTask, `approval-immutability-event-${index}`);
    const key = `approval-immutability-key-${index}`;
    const outcome = await adapter.commitTaskTransition({
      task_id: approvedTask.task_id,
      expected_revision: 0,
      next_task: nextTask,
      event,
      idempotency_key: key,
      request_digest: requestDigest({ operation: 'commitTaskTransition', idempotency_key: key,
        task_id: approvedTask.task_id, expected_revision: 0, next_task: nextTask, event }),
    });
    assert.deepEqual(outcome, { status: 'failed_before_commit', error_code: 'OWNER_APPROVAL_FIELDS_IMMUTABLE' });
    assert.deepEqual(await adapter.readTask(approvedTask.task_id), approvedTask);
    assert.equal((await adapter.readTaskEvents(approvedTask.task_id)).length, 1);
  }
});

test('raw JSON: raw-byte entry point rejects duplicate keys before JSON.parse', () => {
  assert.throws(() => validateRawJsonBytes(Buffer.from('{"role":"user","role":"owner"}'), 128),
    /Duplicate JSON object member name/);
});


test('raw JSON: aggregate member budget spans many tiny objects, not only one object', () => {
  const manySmallObjects = '[' + Array.from({ length: 5_000 }, (_, index) => `{"k${index}":0}`).join(',') + ']';
  assert.throws(() => assertNoDuplicateJsonMemberNames(manySmallObjects, {
    maxMembers: 4_096,
    maxTokens: 20_000,
  }), /aggregate member budget/);
});

test('raw JSON: byte validation applies before scanning and accepts the exact configured byte cap', () => {
  assert.equal(validateRawJsonBytes(Buffer.from('0'), 1), '0');
  assert.throws(() => validateRawJsonBytes(Buffer.from('00'), 1), /byte limit/);
  assert.throws(() => validateRawJsonBytes(Buffer.from([0xc3, 0x28]), 8), /Invalid UTF-8/);
});
