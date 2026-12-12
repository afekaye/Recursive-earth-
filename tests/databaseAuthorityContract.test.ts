import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

type Mutation = {
  transactionId: string;
  actorId: string;
  fingerprint: string;
  accountId: string;
  amount: number;
};

type AuthoritativeReceipt = {
  transactionId: string;
  actorId: string;
  fingerprint: string;
  accountId: string;
  amount: number;
  resultingBalance: number;
  committedAt: string;
};

type AuditRecord = {
  id: string;
  transactionId: string;
  actorId: string;
  event: 'BUSINESS_MUTATION_COMMITTED';
};

type CommitOutcome =
  | { status: 'committed' | 'already_committed'; receipt: AuthoritativeReceipt }
  | { status: 'rejected_unauthorized' | 'conflict'; message: string };

type CommitFault = 'before_commit' | 'after_commit_before_ack';

type AuthoritativeCheckpoint = {
  id: string;
  sequence: number;
  business: Array<[string, number]>;
  receipts: AuthoritativeReceipt[];
  audits: AuditRecord[];
  digest: string;
};

type OfflineProjection = {
  transactionId: string;
  status: 'pending' | 'completed';
  authoritativeReceipt?: AuthoritativeReceipt;
};

class AmbiguousCommitAcknowledgementError extends Error {
  constructor() {
    super('The authoritative transaction committed, but its acknowledgement was lost.');
    this.name = 'AmbiguousCommitAcknowledgementError';
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function checkpointDigest(input: Omit<AuthoritativeCheckpoint, 'digest'>): string {
  return createHash('sha256').update(stableJson(input)).digest('hex');
}

/**
 * Test-only model of the database-authority contract.
 * It is deliberately isolated from production store, Supabase, and network code.
 */
class SyntheticAuthoritativeDatabase {
  private receipts = new Map<string, AuthoritativeReceipt>();
  private business = new Map<string, number>();
  private audits: AuditRecord[] = [];
  private sequence = 0;
  private lockTail: Promise<void> = Promise.resolve();

  private async withTransactionLock<T>(work: () => T): Promise<T> {
    const previous = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return work();
    } finally {
      release();
    }
  }

  async commitMutation(mutation: Mutation, fault?: CommitFault): Promise<CommitOutcome> {
    return this.withTransactionLock(() => {
      const existing = this.receipts.get(mutation.transactionId);
      if (existing) {
        if (existing.actorId !== mutation.actorId) {
          return { status: 'rejected_unauthorized', message: 'Transaction belongs to another actor.' };
        }
        if (existing.fingerprint !== mutation.fingerprint) {
          return { status: 'conflict', message: 'Transaction ID was reused with a different payload.' };
        }
        return { status: 'already_committed', receipt: existing };
      }

      const nextBusiness = new Map(this.business);
      const resultingBalance = (nextBusiness.get(mutation.accountId) || 0) + mutation.amount;
      nextBusiness.set(mutation.accountId, resultingBalance);

      const receipt: AuthoritativeReceipt = {
        transactionId: mutation.transactionId,
        actorId: mutation.actorId,
        fingerprint: mutation.fingerprint,
        accountId: mutation.accountId,
        amount: mutation.amount,
        resultingBalance,
        committedAt: new Date(0).toISOString(),
      };
      const nextReceipts = new Map(this.receipts);
      nextReceipts.set(mutation.transactionId, receipt);
      const audit: AuditRecord = {
        id: `audit:${mutation.transactionId}`,
        transactionId: mutation.transactionId,
        actorId: mutation.actorId,
        event: 'BUSINESS_MUTATION_COMMITTED',
      };
      const nextAudits = [...this.audits, audit];

      if (fault === 'before_commit') {
        throw new Error('Injected failure before authoritative commit.');
      }

      // This assignment models one atomic database transaction boundary.
      this.business = nextBusiness;
      this.receipts = nextReceipts;
      this.audits = nextAudits;
      this.sequence += 1;

      if (fault === 'after_commit_before_ack') {
        throw new AmbiguousCommitAcknowledgementError();
      }
      return { status: 'committed', receipt };
    });
  }

  getBalance(accountId: string): number {
    return this.business.get(accountId) || 0;
  }

  getReceipt(transactionId: string): AuthoritativeReceipt | undefined {
    return this.receipts.get(transactionId);
  }

  listReceipts(): AuthoritativeReceipt[] {
    return [...this.receipts.values()];
  }

  listAudits(): AuditRecord[] {
    return [...this.audits];
  }

  createCheckpoint(id: string): AuthoritativeCheckpoint {
    const body = {
      id,
      sequence: this.sequence,
      business: [...this.business.entries()].sort(([a], [b]) => a.localeCompare(b)),
      receipts: [...this.receipts.values()].sort((a, b) => a.transactionId.localeCompare(b.transactionId)),
      audits: [...this.audits],
    };
    return { ...body, digest: checkpointDigest(body) };
  }
}

class LocalReceiptArchive {
  private readonly receipts = new Map<string, AuthoritativeReceipt>();

  static rebuild(checkpoint: AuthoritativeCheckpoint): LocalReceiptArchive {
    const { digest, ...body } = checkpoint;
    if (checkpointDigest(body) !== digest) {
      throw new Error('Authoritative checkpoint integrity verification failed.');
    }
    const archive = new LocalReceiptArchive();
    for (const receipt of checkpoint.receipts) {
      if (archive.receipts.has(receipt.transactionId)) {
        throw new Error('Checkpoint contains duplicate transaction receipts.');
      }
      archive.receipts.set(receipt.transactionId, receipt);
    }
    return archive;
  }

  lookup(transactionId: string): AuthoritativeReceipt | undefined {
    return this.receipts.get(transactionId);
  }

  size(): number {
    return this.receipts.size;
  }
}

async function submitOfflineMutation(
  database: SyntheticAuthoritativeDatabase,
  mutation: Mutation,
  projection: OfflineProjection,
  fault?: CommitFault
): Promise<OfflineProjection> {
  projection.status = 'pending';
  delete projection.authoritativeReceipt;
  try {
    const outcome = await database.commitMutation(mutation, fault);
    if (outcome.status === 'committed' || outcome.status === 'already_committed') {
      projection.status = 'completed';
      projection.authoritativeReceipt = outcome.receipt;
    }
  } catch {
    // A timeout or ambiguous acknowledgement is never itself proof of commit.
    projection.status = 'pending';
    delete projection.authoritativeReceipt;
  }
  return projection;
}

function mutation(transactionId: string, amount = 25): Mutation {
  return {
    transactionId,
    actorId: 'synthetic-owner',
    fingerprint: `fingerprint:${transactionId}:${amount}`,
    accountId: 'synthetic-account',
    amount,
  };
}

test('DB authority contract: receipt, audit, and business state commit atomically', async () => {
  const database = new SyntheticAuthoritativeDatabase();
  await assert.rejects(database.commitMutation(mutation('atomic-fail'), 'before_commit'));

  assert.equal(database.getBalance('synthetic-account'), 0);
  assert.equal(database.getReceipt('atomic-fail'), undefined);
  assert.equal(database.listAudits().length, 0);

  const committed = await database.commitMutation(mutation('atomic-ok'));
  assert.equal(committed.status, 'committed');
  assert.equal(database.getBalance('synthetic-account'), 25);
  assert.equal(database.getReceipt('atomic-ok')?.amount, 25);
  assert.equal(database.listAudits().filter((entry) => entry.transactionId === 'atomic-ok').length, 1);
});

test('DB authority contract: ambiguous commit acknowledgement recovers idempotently by transaction ID', async () => {
  const database = new SyntheticAuthoritativeDatabase();
  const submitted = mutation('ambiguous-ack');
  const projection: OfflineProjection = { transactionId: submitted.transactionId, status: 'pending' };

  await submitOfflineMutation(database, submitted, projection, 'after_commit_before_ack');
  assert.equal(projection.status, 'pending', 'lost acknowledgement must not be shown as completed');
  assert.ok(database.getReceipt(submitted.transactionId), 'the database may have committed despite the lost acknowledgement');
  assert.equal(database.getBalance(submitted.accountId), 25);

  await submitOfflineMutation(database, submitted, projection);
  assert.equal(projection.status, 'completed', 'retry must recover the authoritative receipt');
  assert.equal(projection.authoritativeReceipt?.transactionId, submitted.transactionId);
  assert.equal(database.getBalance(submitted.accountId), 25, 'idempotent retry must not apply business state twice');
  assert.equal(database.listAudits().filter((entry) => entry.transactionId === submitted.transactionId).length, 1);
});

test('DB authority contract: concurrent duplicate submissions produce one business commit, receipt, and audit', async () => {
  const database = new SyntheticAuthoritativeDatabase();
  const submitted = mutation('concurrent-duplicate', 7);
  const outcomes = await Promise.all(
    Array.from({ length: 32 }, () => database.commitMutation(submitted))
  );

  assert.equal(outcomes.filter((outcome) => outcome.status === 'committed').length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'already_committed').length, 31);
  assert.equal(database.getBalance(submitted.accountId), 7);
  assert.equal(database.listReceipts().filter((receipt) => receipt.transactionId === submitted.transactionId).length, 1);
  assert.equal(database.listAudits().filter((audit) => audit.transactionId === submitted.transactionId).length, 1);
});

test('DB authority contract: checkpoint rebuild restores exact historical receipt lookup and detects tampering', async () => {
  const database = new SyntheticAuthoritativeDatabase();
  const historical = [mutation('history-1', 3), mutation('history-2', 5), mutation('history-3', 9)];
  for (const item of historical) {
    const outcome = await database.commitMutation(item);
    assert.equal(outcome.status, 'committed');
  }

  const checkpoint = database.createCheckpoint('authoritative-checkpoint-1');
  const rebuilt = LocalReceiptArchive.rebuild(checkpoint);
  assert.equal(rebuilt.size(), historical.length);
  for (const item of historical) {
    assert.deepEqual(rebuilt.lookup(item.transactionId), database.getReceipt(item.transactionId));
  }

  const tampered = {
    ...checkpoint,
    receipts: checkpoint.receipts.map((receipt, index) =>
      index === 0 ? { ...receipt, amount: receipt.amount + 1 } : receipt
    ),
  };
  assert.throws(() => LocalReceiptArchive.rebuild(tampered), /integrity verification failed/);
});

test('DB authority contract: uncommitted offline mutation remains pending and has no completed receipt', async () => {
  const database = new SyntheticAuthoritativeDatabase();
  const submitted = mutation('not-committed');
  const projection: OfflineProjection = { transactionId: submitted.transactionId, status: 'pending' };

  await submitOfflineMutation(database, submitted, projection, 'before_commit');

  assert.equal(projection.status, 'pending');
  assert.equal(projection.authoritativeReceipt, undefined);
  assert.equal(database.getReceipt(submitted.transactionId), undefined);
  assert.equal(database.getBalance(submitted.accountId), 0);
  assert.equal(database.listAudits().length, 0);
});
