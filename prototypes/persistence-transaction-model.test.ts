/**
 * Isolated synthetic model of the proposed Recursive Earth persistence protocol.
 *
 * This is NOT RecursiveEarthStore, filesystem persistence, Supabase integration,
 * or production recovery code. It tests ordering and failure-state invariants only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

type State = {
  revision: number;
  ownerClaimed: boolean;
  recoinBalance: number;
  auditEvents: string[];
};

type FailurePoint =
  | 'write-generation'
  | 'flush-generation'
  | 'verify-generation'
  | 'write-pointer'
  | 'flush-pointer'
  | 'publish';

type Generation = { id: string; payload: State; digest: string };
type CommitPointer = { generationId: string; digest: string };

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

class MemoryDurabilityAdapter {
  readonly durableGenerations = new Map<string, Generation>();
  durablePointer: CommitPointer;
  volatilePointer: CommitPointer | null = null;
  failAt: FailurePoint | null = null;

  constructor(initial: State) {
    const generation: Generation = {
      id: `generation-${initial.revision}`,
      payload: structuredClone(initial),
      digest: digest(initial),
    };
    this.durableGenerations.set(generation.id, generation);
    this.durablePointer = { generationId: generation.id, digest: generation.digest };
  }

  private inject(point: FailurePoint): void {
    if (this.failAt === point) throw new Error(`injected:${point}`);
  }

  async writeGeneration(generation: Generation): Promise<void> {
    this.inject('write-generation');
    // A write is staged; it is not durable until flushGeneration succeeds.
    this.stagedGeneration = structuredClone(generation);
  }

  private stagedGeneration: Generation | null = null;

  async flushGeneration(): Promise<void> {
    this.inject('flush-generation');
    assert.ok(this.stagedGeneration, 'generation must be staged before flush');
    this.durableGenerations.set(this.stagedGeneration.id, structuredClone(this.stagedGeneration));
    this.stagedGeneration = null;
  }

  async verifyGeneration(id: string, expectedDigest: string): Promise<boolean> {
    this.inject('verify-generation');
    const generation = this.durableGenerations.get(id);
    return Boolean(
      generation &&
      generation.digest === expectedDigest &&
      digest(generation.payload) === expectedDigest,
    );
  }

  async writePointer(pointer: CommitPointer): Promise<void> {
    this.inject('write-pointer');
    this.volatilePointer = structuredClone(pointer);
  }

  async flushPointer(): Promise<void> {
    this.inject('flush-pointer');
    assert.ok(this.volatilePointer, 'commit pointer must be staged before flush');
    this.durablePointer = structuredClone(this.volatilePointer);
    this.volatilePointer = null;
  }

  crash(): void {
    // Unflushed pointer writes disappear. Durable generations may remain orphaned.
    this.volatilePointer = null;
    this.stagedGeneration = null;
  }

  recover(): State {
    const pointer = this.durablePointer;
    const generation = this.durableGenerations.get(pointer.generationId);
    if (
      !generation ||
      generation.digest !== pointer.digest ||
      digest(generation.payload) !== pointer.digest
    ) {
      throw new Error('recovery-unavailable');
    }
    return structuredClone(generation.payload);
  }
}

type CommitResult =
  | { status: 'committed'; revision: number; receipt: CommitPointer }
  | { status: 'not_committed'; stage: FailurePoint | 'backup'; recoveryRequired: true }
  | { status: 'indeterminate'; stage: 'flush-pointer' | 'publish'; recoveryRequired: true };

class TransactionModel {
  state: State;
  recoveryRequired = false;
  readonly adapter: MemoryDurabilityAdapter;
  readonly externalEffects: string[] = [];

  constructor(initial: State, adapter = new MemoryDurabilityAdapter(initial)) {
    this.state = structuredClone(initial);
    this.adapter = adapter;
  }

  async transact(
    mutate: (candidate: State) => void,
    options: { backup?: () => Promise<boolean>; effect?: string } = {},
  ): Promise<CommitResult> {
    if (this.recoveryRequired) {
      return { status: 'not_committed', stage: 'backup', recoveryRequired: true };
    }

    if (options.backup && !(await options.backup())) {
      this.recoveryRequired = true;
      return { status: 'not_committed', stage: 'backup', recoveryRequired: true };
    }

    const candidate = structuredClone(this.state);
    mutate(candidate);
    candidate.revision = this.state.revision + 1;
    const generationId = `generation-${candidate.revision}`;
    const candidateDigest = digest(candidate);
    let stage: FailurePoint = 'write-generation';

    try {
      await this.adapter.writeGeneration({
        id: generationId,
        payload: candidate,
        digest: candidateDigest,
      });
      stage = 'flush-generation';
      await this.adapter.flushGeneration();
      stage = 'verify-generation';
      if (!(await this.adapter.verifyGeneration(generationId, candidateDigest))) {
        throw new Error('generation-verification-failed');
      }
      stage = 'write-pointer';
      await this.adapter.writePointer({
        generationId,
        digest: candidateDigest,
      });
      stage = 'flush-pointer';
      await this.adapter.flushPointer();
      stage = 'publish';
      if (this.adapter.failAt === 'publish') throw new Error('injected:publish');

      // Publish state and trigger dependent effects only after verified commit.
      this.state = candidate;
      if (options.effect) this.externalEffects.push(options.effect);
      return {
        status: 'committed',
        revision: candidate.revision,
        receipt: { generationId, digest: candidateDigest },
      };
    } catch {
      this.recoveryRequired = true;
      if (stage === 'flush-pointer' || stage === 'publish') {
        return { status: 'indeterminate', stage, recoveryRequired: true };
      }
      return { status: 'not_committed', stage, recoveryRequired: true };
    }
  }

  recoverAfterRestart(): void {
    this.state = this.adapter.recover();
    this.recoveryRequired = false;
  }
}

const initialState = (): State => ({
  revision: 0,
  ownerClaimed: false,
  recoinBalance: 10,
  auditEvents: [],
});

test('successful candidate commit publishes state and only then emits its external effect', async () => {
  const model = new TransactionModel(initialState());
  const result = await model.transact(
    (candidate) => {
      candidate.ownerClaimed = true;
      candidate.auditEvents.push('owner-claim');
    },
    { effect: 'profile-sync' },
  );

  assert.equal(result.status, 'committed');
  assert.equal(model.state.ownerClaimed, true);
  assert.deepEqual(model.state.auditEvents, ['owner-claim']);
  assert.deepEqual(model.externalEffects, ['profile-sync']);
  assert.equal(model.adapter.recover().ownerClaimed, true);
});

test('pre-commit failures preserve the previous state and suppress external effects', async (t) => {
  const points: FailurePoint[] = [
    'write-generation',
    'flush-generation',
    'verify-generation',
    'write-pointer',
  ];

  for (const point of points) {
    await t.test(point, async () => {
      const model = new TransactionModel(initialState());
      model.adapter.failAt = point;
      const result = await model.transact(
        (candidate) => {
          candidate.ownerClaimed = true;
          candidate.auditEvents.push('must-not-commit');
        },
        { effect: 'must-not-sync' },
      );

      assert.equal(result.status, 'not_committed');
      assert.equal(model.state.ownerClaimed, false);
      assert.deepEqual(model.state.auditEvents, []);
      assert.deepEqual(model.externalEffects, []);
      model.adapter.crash();
      model.recoverAfterRestart();
      assert.equal(model.state.ownerClaimed, false);
    });
  }
});

test('pointer flush uncertainty is indeterminate and restart selects the prior durable generation', async () => {
  const model = new TransactionModel(initialState());
  model.adapter.failAt = 'flush-pointer';

  const result = await model.transact(
    (candidate) => { candidate.ownerClaimed = true; },
    { effect: 'must-not-sync' },
  );

  assert.deepEqual(result, {
    status: 'indeterminate',
    stage: 'flush-pointer',
    recoveryRequired: true,
  });
  assert.equal(model.state.ownerClaimed, false);
  assert.deepEqual(model.externalEffects, []);

  model.adapter.crash();
  model.recoverAfterRestart();
  assert.equal(model.state.ownerClaimed, false);
});

test('crash after durable pointer flush but before in-memory publish recovers the committed candidate', async () => {
  const model = new TransactionModel(initialState());
  model.adapter.failAt = 'publish';

  const result = await model.transact(
    (candidate) => { candidate.ownerClaimed = true; },
    { effect: 'must-not-run-before-publish' },
  );

  assert.deepEqual(result, {
    status: 'indeterminate',
    stage: 'publish',
    recoveryRequired: true,
  });
  assert.equal(model.state.ownerClaimed, false);
  assert.deepEqual(model.externalEffects, []);

  model.adapter.crash();
  model.recoverAfterRestart();
  assert.equal(model.state.ownerClaimed, true);
});

test('pre-operation backup failure blocks mutation and all dependent effects', async () => {
  const model = new TransactionModel(initialState());
  const result = await model.transact(
    (candidate) => { candidate.recoinBalance -= 5; },
    { backup: async () => false, effect: 'ledger-sync' },
  );

  assert.equal(result.status, 'not_committed');
  assert.equal(model.state.recoinBalance, 10);
  assert.deepEqual(model.externalEffects, []);
});

test('recovery-required mode rejects later writes until explicit recovery succeeds', async () => {
  const model = new TransactionModel(initialState());
  model.adapter.failAt = 'write-generation';
  const first = await model.transact((candidate) => { candidate.ownerClaimed = true; });
  assert.equal(first.status, 'not_committed');

  model.adapter.failAt = null;
  const blocked = await model.transact((candidate) => { candidate.recoinBalance -= 1; });
  assert.equal(blocked.status, 'not_committed');
  assert.equal(model.state.recoinBalance, 10);

  model.adapter.crash();
  model.recoverAfterRestart();
  const retried = await model.transact((candidate) => { candidate.recoinBalance -= 1; });
  assert.equal(retried.status, 'committed');
  assert.equal(model.state.recoinBalance, 9);
});

test('recovery fails closed when the durable commit pointer references invalid bytes', () => {
  const adapter = new MemoryDurabilityAdapter(initialState());
  adapter.durablePointer = {
    generationId: 'missing-generation',
    digest: 'not-a-real-digest',
  };
  assert.throws(() => adapter.recover(), /recovery-unavailable/);
});
