/**
 * Synthetic aggregate-transaction tests for RECOIN and linked domain records.
 *
 * This model does not execute RecursiveEarthStore, issue real RECOIN, access
 * real wallets, or authorize any production economic capability.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type Wallet = { balance: number; earned: number };
type LedgerEntry = { key: string; from: string; to: string; amount: number; kind: string };
type AggregateState = {
  generation: number;
  wallets: Record<string, Wallet>;
  ledger: LedgerEntry[];
  loveContributions: string[];
  valueItems: string[];
  ulvees: string[];
  ucre: string[];
  projects: string[];
  twins: string[];
  loginSessions: string[];
  cooldowns: Record<string, number>;
  audit: string[];
  outbox: string[];
};

class AggregateStore {
  durable: AggregateState = {
    generation: 0,
    wallets: {
      alice: { balance: 100, earned: 100 },
      treasury: { balance: 0, earned: 0 },
    },
    ledger: [],
    loveContributions: [],
    valueItems: [],
    ulvees: [],
    ucre: [],
    projects: [],
    twins: [],
    loginSessions: [],
    cooldowns: {},
    audit: [],
    outbox: [],
  };
  failNextCommit = false;
  commitCount = 0;

  read(): AggregateState {
    return structuredClone(this.durable);
  }

  commit(candidate: AggregateState): void {
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('aggregate-commit-failed');
    }
    candidate.generation = this.durable.generation + 1;
    this.durable = structuredClone(candidate);
    this.commitCount += 1;
  }
}

type Result =
  | { status: 'committed'; generation: number; duplicate?: boolean }
  | { status: 'not_committed'; error: string };

function transfer(
  store: AggregateStore,
  input: { key: string; from: string; to: string; amount: number },
): Result {
  const candidate = store.read();
  const prior = candidate.ledger.find((entry) => entry.key === input.key);
  if (prior) {
    return { status: 'committed', generation: candidate.generation, duplicate: true };
  }
  const from = candidate.wallets[input.from];
  const to = candidate.wallets[input.to];
  if (!from || !to || input.amount <= 0 || from.earned < input.amount) {
    return { status: 'not_committed', error: 'transfer-validation-failed' };
  }
  from.earned -= input.amount;
  from.balance -= input.amount;
  to.earned += input.amount;
  to.balance += input.amount;
  candidate.ledger.push({
    key: input.key,
    from: input.from,
    to: input.to,
    amount: input.amount,
    kind: 'transfer',
  });
  candidate.audit.push(`transfer:${input.key}`);
  candidate.outbox.push(`deliver:${input.key}`);
  try {
    store.commit(candidate);
    return { status: 'committed', generation: store.durable.generation };
  } catch (error) {
    return { status: 'not_committed', error: error instanceof Error ? error.message : 'unknown' };
  }
}


function awardLoginReward(
  store: AggregateStore,
  input: { sessionId: string; amount: number; now: number },
): Result {
  const candidate = store.read();
  if (candidate.loginSessions.includes(input.sessionId)) {
    return { status: 'committed', generation: candidate.generation, duplicate: true };
  }
  const lastAward = candidate.cooldowns.alice ?? 0;
  if (input.now - lastAward < 15 * 60_000) {
    return { status: 'not_committed', error: 'login-reward-cooldown' };
  }
  const wallet = candidate.wallets.alice;
  if (!wallet || input.amount <= 0) {
    return { status: 'not_committed', error: 'login-reward-validation-failed' };
  }
  wallet.earned += input.amount;
  wallet.balance += input.amount;
  candidate.loginSessions.push(input.sessionId);
  candidate.cooldowns.alice = input.now;
  candidate.ledger.push({
    key: `login:${input.sessionId}`,
    from: 'policy-issuance',
    to: 'alice',
    amount: input.amount,
    kind: 'login-reward',
  });
  candidate.audit.push(`login-reward:${input.sessionId}`);
  candidate.outbox.push(`deliver:login:${input.sessionId}`);
  try {
    store.commit(candidate);
    return { status: 'committed', generation: store.durable.generation };
  } catch (error) {
    return { status: 'not_committed', error: error instanceof Error ? error.message : 'unknown' };
  }
}

function submitLoveContribution(
  store: AggregateStore,
  input: { key: string; amount: number; contributionId: string; valueId: string; ulveesId: string },
): Result {
  const candidate = store.read();
  if (candidate.ledger.some((entry) => entry.key === input.key)) {
    return { status: 'committed', generation: candidate.generation, duplicate: true };
  }
  const wallet = candidate.wallets.alice;
  if (!wallet || input.amount <= 0 || wallet.earned < input.amount) {
    return { status: 'not_committed', error: 'love-contribution-validation-failed' };
  }
  wallet.earned += input.amount;
  wallet.balance += input.amount;
  candidate.ledger.push({
    key: input.key,
    from: 'policy-issuance',
    to: 'alice',
    amount: input.amount,
    kind: 'love-award',
  });
  candidate.valueItems.push(input.valueId);
  candidate.ulvees.push(input.ulveesId);
  candidate.loveContributions.push(input.contributionId);
  candidate.audit.push(`love:${input.contributionId}`);
  candidate.outbox.push(`deliver:${input.key}`);
  try {
    store.commit(candidate);
    return { status: 'committed', generation: store.durable.generation };
  } catch (error) {
    return { status: 'not_committed', error: error instanceof Error ? error.message : 'unknown' };
  }
}

function createAtomicProject(
  store: AggregateStore,
  input: { ucreId: string; projectId: string; twinId: string },
): Result {
  const candidate = store.read();
  candidate.ucre.push(input.ucreId);
  candidate.projects.push(input.projectId);
  candidate.twins.push(input.twinId);
  candidate.audit.push(`atomic-project:${input.projectId}`);
  candidate.outbox.push(`deliver:atomic-project:${input.projectId}`);
  try {
    store.commit(candidate);
    return { status: 'committed', generation: store.durable.generation };
  } catch (error) {
    return { status: 'not_committed', error: error instanceof Error ? error.message : 'unknown' };
  }
}

test('failed transfer commit publishes no debit, credit or ledger entry', () => {
  const store = new AggregateStore();
  store.failNextCommit = true;
  const result = transfer(store, { key: 'xfer-1', from: 'alice', to: 'treasury', amount: 25 });

  assert.equal(result.status, 'not_committed');
  assert.equal(store.durable.wallets.alice.earned, 100);
  assert.equal(store.durable.wallets.treasury.earned, 0);
  assert.equal(store.durable.ledger.length, 0);
  assert.equal(store.durable.generation, 0);
  assert.deepEqual(store.durable.audit, []);
  assert.deepEqual(store.durable.outbox, []);
});

test('successful transfer retry with same idempotency key does not double debit or credit', () => {
  const store = new AggregateStore();
  const input = { key: 'xfer-idempotent', from: 'alice', to: 'treasury', amount: 30 };
  const first = transfer(store, input);
  const commitsAfterFirst = store.commitCount;
  const retry = transfer(store, input);

  assert.equal(first.status, 'committed');
  assert.equal(retry.status, 'committed');
  assert.equal(retry.duplicate, true);
  assert.equal(store.durable.wallets.alice.earned, 70);
  assert.equal(store.durable.wallets.treasury.earned, 30);
  assert.equal(store.durable.ledger.filter((entry) => entry.key === input.key).length, 1);
  assert.equal(store.commitCount, commitsAfterFirst);
});


test('failed login reward commit leaves wallet, ledger, session marker, cooldown, audit and outbox unchanged', () => {
  const store = new AggregateStore();
  store.failNextCommit = true;
  const result = awardLoginReward(store, { sessionId: 'synthetic-session-1', amount: 5, now: 1_000_000 });

  assert.equal(result.status, 'not_committed');
  assert.equal(store.durable.wallets.alice.earned, 100);
  assert.deepEqual(store.durable.loginSessions, []);
  assert.deepEqual(store.durable.cooldowns, {});
  assert.deepEqual(store.durable.audit, []);
  assert.deepEqual(store.durable.outbox, []);
  assert.equal(store.durable.ledger.length, 0);
});

test('login reward commits session idempotency marker and outbox with wallet credit', () => {
  const store = new AggregateStore();
  const input = { sessionId: 'synthetic-session-2', amount: 5, now: 1_000_000 };
  const first = awardLoginReward(store, input);
  const commitsAfterFirst = store.commitCount;
  const retry = awardLoginReward(store, input);

  assert.equal(first.status, 'committed');
  assert.equal(retry.status, 'committed');
  assert.equal(retry.duplicate, true);
  assert.equal(store.durable.wallets.alice.earned, 105);
  assert.deepEqual(store.durable.loginSessions, ['synthetic-session-2']);
  assert.deepEqual(store.durable.audit, ['login-reward:synthetic-session-2']);
  assert.deepEqual(store.durable.outbox, ['deliver:login:synthetic-session-2']);
  assert.equal(store.commitCount, commitsAfterFirst);
});

test('LOVE contribution commit failure leaves no award or linked records', () => {
  const store = new AggregateStore();
  store.failNextCommit = true;
  const result = submitLoveContribution(store, {
    key: 'love:alice:care',
    amount: 18,
    contributionId: 'contribution-1',
    valueId: 'value-1',
    ulveesId: 'ulvees-1',
  });

  assert.equal(result.status, 'not_committed');
  assert.equal(store.durable.wallets.alice.earned, 100);
  assert.equal(store.durable.ledger.length, 0);
  assert.deepEqual(store.durable.loveContributions, []);
  assert.deepEqual(store.durable.valueItems, []);
  assert.deepEqual(store.durable.ulvees, []);
  assert.equal(store.durable.generation, 0);
});

test('successful LOVE contribution commits award, value, ULVEES and contribution together', () => {
  const store = new AggregateStore();
  const result = submitLoveContribution(store, {
    key: 'love:alice:help',
    amount: 18,
    contributionId: 'contribution-2',
    valueId: 'value-2',
    ulveesId: 'ulvees-2',
  });

  assert.equal(result.status, 'committed');
  assert.equal(store.durable.wallets.alice.earned, 118);
  assert.equal(store.durable.ledger.length, 1);
  assert.deepEqual(store.durable.loveContributions, ['contribution-2']);
  assert.deepEqual(store.durable.valueItems, ['value-2']);
  assert.deepEqual(store.durable.ulvees, ['ulvees-2']);
  assert.equal(store.durable.generation, 1);
});

test('failed Atomic Earth aggregate commit publishes neither orphan UCRE nor project/twin', () => {
  const store = new AggregateStore();
  store.failNextCommit = true;
  const result = createAtomicProject(store, {
    ucreId: 'ucre-1',
    projectId: 'project-1',
    twinId: 'twin-1',
  });

  assert.equal(result.status, 'not_committed');
  assert.deepEqual(store.durable.ucre, []);
  assert.deepEqual(store.durable.projects, []);
  assert.deepEqual(store.durable.twins, []);
  assert.equal(store.durable.generation, 0);
});

test('successful Atomic Earth aggregate commits UCRE, project and twin in one generation', () => {
  const store = new AggregateStore();
  const result = createAtomicProject(store, {
    ucreId: 'ucre-2',
    projectId: 'project-2',
    twinId: 'twin-2',
  });

  assert.equal(result.status, 'committed');
  assert.deepEqual(store.durable.ucre, ['ucre-2']);
  assert.deepEqual(store.durable.projects, ['project-2']);
  assert.deepEqual(store.durable.twins, ['twin-2']);
  assert.equal(store.durable.generation, 1);
});
