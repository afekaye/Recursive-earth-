import { createHash } from 'node:crypto';

export type RecoinTransferWalletFixture = {
  walletId: string;
  openingBalance: number;
  openingBalanceApprovalRef: string;
  frozen?: boolean;
};

export type RecoinTransferWalletProjection = {
  walletId: string;
  openingBalance: number;
  openingBalanceApprovalRef: string;
  balance: number;
  frozen: boolean;
};

export type RecoinTransferPosting = {
  postingId: string;
  transactionId: string;
  sequence: number;
  walletId: string;
  counterpartyWalletId: string;
  direction: 'debit' | 'credit';
  amount: number;
  signedUnits: number;
  createdAt: string;
  previousHash: string;
  eventHash: string;
};

export type RecoinTransferReceipt = {
  actorId: string;
  operation: 'transfer';
  idempotencyKeyHash: string;
  payloadHash: string;
  transactionId: string;
  sourceWalletId: string;
  destinationWalletId: string;
  amount: number;
  debitPostingId: string;
  creditPostingId: string;
  status: 'committed';
  createdAt: string;
};

export type RecoinTransferSnapshot = {
  schemaVersion: 1;
  revision: number;
  wallets: RecoinTransferWalletProjection[];
  postings: RecoinTransferPosting[];
  receipts: RecoinTransferReceipt[];
};

export type RecoinTransferRequest = {
  actorId: string;
  idempotencyKey: string;
  sourceWalletId: string;
  destinationWalletId: string;
  amount: number;
  note: string;
};

export type RecoinTransferCommitResult = 'committed' | 'failed' | 'ambiguous' | 'conflict';

export type RecoinTransferResult =
  | { ok: true; replay: boolean; receipt: RecoinTransferReceipt }
  | {
      ok: false;
      code:
        | 'invalid_request'
        | 'not_found'
        | 'frozen'
        | 'insufficient_funds'
        | 'idempotency_conflict'
        | 'commit_failed'
        | 'commit_conflict'
        | 'commit_ambiguous'
        | 'integrity_failure';
      message: string;
    };

const GENESIS_HASH = '0'.repeat(64);
const HEX_256 = /^[a-f0-9]{64}$/;

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function cloneSnapshot(snapshot: RecoinTransferSnapshot): RecoinTransferSnapshot {
  return {
    schemaVersion: snapshot.schemaVersion,
    revision: snapshot.revision,
    wallets: snapshot.wallets.map(wallet => ({ ...wallet })),
    postings: snapshot.postings.map(posting => ({ ...posting })),
    receipts: snapshot.receipts.map(receipt => ({ ...receipt })),
  };
}

function canonicalNote(note: string): string {
  return note.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function hashPosting(posting: Omit<RecoinTransferPosting, 'eventHash'>): string {
  return sha256(JSON.stringify({
    postingId: posting.postingId,
    transactionId: posting.transactionId,
    sequence: posting.sequence,
    walletId: posting.walletId,
    counterpartyWalletId: posting.counterpartyWalletId,
    direction: posting.direction,
    amount: posting.amount,
    signedUnits: posting.signedUnits,
    createdAt: posting.createdAt,
    previousHash: posting.previousHash,
  }));
}

function keyHashFor(request: RecoinTransferRequest): string {
  return sha256(JSON.stringify({
    actorId: request.actorId,
    operation: 'transfer',
    idempotencyKey: request.idempotencyKey,
  }));
}

function payloadHashFor(request: RecoinTransferRequest): string {
  return sha256(JSON.stringify({
    actorId: request.actorId,
    operation: 'transfer',
    sourceWalletId: request.sourceWalletId,
    destinationWalletId: request.destinationWalletId,
    amount: request.amount,
    note: canonicalNote(request.note),
  }));
}

function validateRequest(request: RecoinTransferRequest): string | null {
  if (!request || typeof request !== 'object') return 'A transfer request is required.';
  if (typeof request.actorId !== 'string' || !request.actorId.trim() || request.actorId.trim() !== request.actorId) return 'A valid canonical actor ID is required.';
  if (
    typeof request.idempotencyKey !== 'string' ||
    request.idempotencyKey.length < 16 ||
    request.idempotencyKey.length > 128 ||
    request.idempotencyKey.trim() !== request.idempotencyKey
  ) return 'A stable idempotency key between 16 and 128 characters is required.';
  if (typeof request.sourceWalletId !== 'string' || !request.sourceWalletId.trim() || request.sourceWalletId.trim() !== request.sourceWalletId) return 'A canonical source wallet ID is required.';
  if (typeof request.destinationWalletId !== 'string' || !request.destinationWalletId.trim() || request.destinationWalletId.trim() !== request.destinationWalletId) return 'A canonical destination wallet ID is required.';
  if (request.sourceWalletId === request.destinationWalletId) return 'Source and destination wallets must differ.';
  if (typeof request.amount !== 'number' || !Number.isSafeInteger(request.amount) || request.amount <= 0) {
    return 'Transfer amount must be a positive finite safe integer in the canonical smallest unit.';
  }
  if (typeof request.note !== 'string') return 'A transfer note is required.';
  const note = canonicalNote(request.note);
  if (!note || note.length > 500) return 'Transfer note must contain 1–500 normalized characters.';
  return null;
}

export function createRecoinTransferSnapshot(
  fixtures: RecoinTransferWalletFixture[]
): RecoinTransferSnapshot {
  const wallets = fixtures.map(fixture => {
    if (!fixture.walletId || !fixture.walletId.trim() || fixture.walletId.trim() !== fixture.walletId) throw new Error('A canonical wallet ID is required.');
    if (!Number.isSafeInteger(fixture.openingBalance) || fixture.openingBalance < 0) {
      throw new Error('Synthetic opening balance must be a non-negative safe integer.');
    }
    if (!fixture.openingBalanceApprovalRef || !fixture.openingBalanceApprovalRef.trim()) {
      throw new Error('An explicit opening-balance approval reference is required for every fixture wallet.');
    }
    return {
      walletId: fixture.walletId,
      openingBalance: fixture.openingBalance,
      openingBalanceApprovalRef: fixture.openingBalanceApprovalRef,
      balance: fixture.openingBalance,
      frozen: fixture.frozen === true,
    };
  });
  if (new Set(wallets.map(wallet => wallet.walletId)).size !== wallets.length) {
    throw new Error('Wallet IDs must be unique.');
  }
  return { schemaVersion: 1, revision: 0, wallets, postings: [], receipts: [] };
}

export function verifyRecoinTransferSnapshot(snapshot: RecoinTransferSnapshot): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  try {
    if (!snapshot || snapshot.schemaVersion !== 1) return { ok: false, errors: ['Unsupported transfer snapshot schema.'] };
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) errors.push('Snapshot revision must be a non-negative safe integer.');
  if (!Array.isArray(snapshot.wallets) || !Array.isArray(snapshot.postings) || !Array.isArray(snapshot.receipts)) {
    return { ok: false, errors: ['Snapshot collections must be arrays.'] };
  }

  const walletMap = new Map<string, RecoinTransferWalletProjection>();
  for (const wallet of snapshot.wallets) {
    if (!wallet.walletId || walletMap.has(wallet.walletId)) errors.push('Wallet IDs must be present and unique.');
    if (
      typeof wallet.walletId !== 'string' || !wallet.walletId.trim() ||
      !Number.isSafeInteger(wallet.openingBalance) || wallet.openingBalance < 0 ||
      !Number.isSafeInteger(wallet.balance) || wallet.balance < 0 ||
      typeof wallet.openingBalanceApprovalRef !== 'string' || !wallet.openingBalanceApprovalRef.trim() ||
      typeof wallet.frozen !== 'boolean'
    ) errors.push(`Wallet ${wallet.walletId || '(unknown)'} has invalid opening-balance or projection data.`);
    walletMap.set(wallet.walletId, wallet);
  }

  const postingIds = new Set<string>();
  const transactionPostings = new Map<string, RecoinTransferPosting[]>();
  let previousHash = GENESIS_HASH;
  snapshot.postings.forEach((posting, index) => {
    if (!posting.postingId || postingIds.has(posting.postingId)) errors.push('Posting IDs must be present and unique.');
    postingIds.add(posting.postingId);
    if (posting.sequence !== index + 1) errors.push(`Posting sequence gap at index ${index}.`);
    if (!Number.isSafeInteger(posting.amount) || posting.amount <= 0) errors.push(`Posting ${posting.postingId} has an invalid amount.`);
    if (posting.direction !== 'debit' && posting.direction !== 'credit') errors.push(`Posting ${posting.postingId} has an invalid direction.`);
    const expectedSigned = posting.direction === 'debit' ? -posting.amount : posting.amount;
    if (posting.signedUnits !== expectedSigned) errors.push(`Posting ${posting.postingId} has an inconsistent signed amount.`);
    if (!walletMap.has(posting.walletId) || !walletMap.has(posting.counterpartyWalletId)) {
      errors.push(`Posting ${posting.postingId} references an unknown wallet.`);
    }
    if (posting.previousHash !== previousHash) errors.push(`Posting ${posting.postingId} breaks the previous-hash chain.`);
    const { eventHash, ...withoutHash } = posting;
    const expectedHash = hashPosting(withoutHash);
    if (!HEX_256.test(eventHash) || eventHash !== expectedHash) errors.push(`Posting ${posting.postingId} hash verification failed.`);
    previousHash = eventHash;
    const group = transactionPostings.get(posting.transactionId) ?? [];
    group.push(posting);
    transactionPostings.set(posting.transactionId, group);
  });

  const receiptKeys = new Set<string>();
  const receiptTransactions = new Set<string>();
  for (const receipt of snapshot.receipts) {
    if (receiptKeys.has(receipt.idempotencyKeyHash)) errors.push('Idempotency key hashes must be unique.');
    if (receiptTransactions.has(receipt.transactionId)) errors.push('Transaction receipts must be unique.');
    receiptKeys.add(receipt.idempotencyKeyHash);
    receiptTransactions.add(receipt.transactionId);
    if (
      typeof receipt.actorId !== 'string' || !receipt.actorId.trim() ||
      receipt.operation !== 'transfer' || receipt.status !== 'committed' ||
      !HEX_256.test(receipt.idempotencyKeyHash) || !HEX_256.test(receipt.payloadHash)
    ) {
      errors.push(`Receipt ${receipt.transactionId} has invalid identity, status or hash data.`);
    }
    if (receipt.transactionId !== `recoin-transfer-${receipt.idempotencyKeyHash}`) {
      errors.push(`Receipt ${receipt.transactionId} is not bound to its idempotency key.`);
    }
    const group = transactionPostings.get(receipt.transactionId) ?? [];
    if (
      group.length !== 2 ||
      group.filter(posting => posting.direction === 'debit').length !== 1 ||
      group.filter(posting => posting.direction === 'credit').length !== 1
    ) {
      errors.push(`Transaction ${receipt.transactionId} must have exactly one debit and one credit posting.`);
      continue;
    }
    const debit = group.find(posting => posting.direction === 'debit')!;
    const credit = group.find(posting => posting.direction === 'credit')!;
    if (
      debit.amount !== credit.amount ||
      debit.walletId !== receipt.sourceWalletId ||
      credit.walletId !== receipt.destinationWalletId ||
      debit.counterpartyWalletId !== credit.walletId ||
      credit.counterpartyWalletId !== debit.walletId ||
      debit.amount !== receipt.amount ||
      debit.postingId !== receipt.debitPostingId ||
      credit.postingId !== receipt.creditPostingId
    ) errors.push(`Transaction ${receipt.transactionId} has unbalanced or mismatched postings.`);
  }
  if (transactionPostings.size !== receiptTransactions.size) {
    errors.push('Every transfer posting group must have exactly one durable receipt.');
  }

  for (const [walletId, wallet] of walletMap) {
    const journalBalance = wallet.openingBalance + snapshot.postings
      .filter(posting => posting.walletId === walletId)
      .reduce((sum, posting) => sum + posting.signedUnits, 0);
    if (!Number.isSafeInteger(journalBalance) || journalBalance < 0 || journalBalance !== wallet.balance) {
      errors.push(`Wallet ${walletId} projection does not reconcile to its opening balance and journal.`);
    }
  }

  return { ok: errors.length === 0, errors };
  } catch {
    return { ok: false, errors: ['Snapshot contains malformed record data and could not be safely validated.'] };
  }
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  public async runExclusive<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

/**
 * Isolated domain proof-of-concept. It is deliberately not imported by the live store.
 * The caller must provide a durable compare-and-swap commit adapter that commits only
 * when the persisted revision equals expectedRevision. Conflicts and ambiguous outcomes
 * fence this instance until the latest durable snapshot is reloaded and verified.
 */
export class RecoinTransferProtocolPoc {
  private current: RecoinTransferSnapshot;
  private readonly mutex = new AsyncMutex();
  private recoveryRequired = false;

  constructor(initialSnapshot: RecoinTransferSnapshot) {
    const validation = verifyRecoinTransferSnapshot(initialSnapshot);
    if (!validation.ok) throw new Error(`Invalid initial transfer snapshot: ${validation.errors.join('; ')}`);
    this.current = cloneSnapshot(initialSnapshot);
  }

  public snapshot(): RecoinTransferSnapshot {
    if (this.recoveryRequired) {
      throw new Error('Transfer state is stale after an ambiguous commit; reload and verify the durable snapshot before reading or mutating it.');
    }
    return cloneSnapshot(this.current);
  }

  public async transfer(
    request: RecoinTransferRequest,
    durableCommit: (candidate: RecoinTransferSnapshot, expectedRevision: number) => Promise<RecoinTransferCommitResult>
  ): Promise<RecoinTransferResult> {
    const requestError = validateRequest(request);
    if (requestError) return { ok: false, code: 'invalid_request', message: requestError };

    return this.mutex.runExclusive(async () => {
      if (this.recoveryRequired) {
        return {
          ok: false,
          code: 'commit_ambiguous',
          message: 'This protocol instance is fenced after an ambiguous commit. Reload and verify durable state before any further operation.',
        };
      }
      const currentValidation = verifyRecoinTransferSnapshot(this.current);
      if (!currentValidation.ok) {
        return {
          ok: false,
          code: 'integrity_failure',
          message: `Current transfer state failed integrity validation: ${currentValidation.errors.join('; ')}`,
        };
      }

      const idempotencyKeyHash = keyHashFor(request);
      const payloadHash = payloadHashFor(request);
      const existing = this.current.receipts.find(receipt => receipt.idempotencyKeyHash === idempotencyKeyHash);
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          return {
            ok: false,
            code: 'idempotency_conflict',
            message: 'This idempotency key was already used with a different transfer payload.',
          };
        }
        return { ok: true, replay: true, receipt: { ...existing } };
      }

      const source = this.current.wallets.find(wallet => wallet.walletId === request.sourceWalletId);
      const destination = this.current.wallets.find(wallet => wallet.walletId === request.destinationWalletId);
      if (!source || !destination) return { ok: false, code: 'not_found', message: 'Source or destination wallet was not found.' };
      if (source.frozen || destination.frozen) return { ok: false, code: 'frozen', message: 'Frozen wallets cannot participate in transfers.' };
      if (source.balance < request.amount) return { ok: false, code: 'insufficient_funds', message: 'Source wallet has insufficient available balance.' };

      const candidate = cloneSnapshot(this.current);
      candidate.revision = this.current.revision + 1;
      if (!Number.isSafeInteger(candidate.revision)) {
        return { ok: false, code: 'integrity_failure', message: 'Transfer revision exhausted the safe integer range.' };
      }
      const candidateSource = candidate.wallets.find(wallet => wallet.walletId === request.sourceWalletId)!;
      const candidateDestination = candidate.wallets.find(wallet => wallet.walletId === request.destinationWalletId)!;
      candidateSource.balance -= request.amount;
      candidateDestination.balance += request.amount;

      const transactionId = `recoin-transfer-${idempotencyKeyHash}`;
      const createdAt = new Date().toISOString();
      const debitPostingId = `${transactionId}:debit`;
      const creditPostingId = `${transactionId}:credit`;
      const firstPreviousHash = candidate.postings.length
        ? candidate.postings[candidate.postings.length - 1].eventHash
        : GENESIS_HASH;

      const debitWithoutHash: Omit<RecoinTransferPosting, 'eventHash'> = {
        postingId: debitPostingId,
        transactionId,
        sequence: candidate.postings.length + 1,
        walletId: request.sourceWalletId,
        counterpartyWalletId: request.destinationWalletId,
        direction: 'debit',
        amount: request.amount,
        signedUnits: -request.amount,
        createdAt,
        previousHash: firstPreviousHash,
      };
      const debit: RecoinTransferPosting = {
        ...debitWithoutHash,
        eventHash: hashPosting(debitWithoutHash),
      };
      const creditWithoutHash: Omit<RecoinTransferPosting, 'eventHash'> = {
        postingId: creditPostingId,
        transactionId,
        sequence: candidate.postings.length + 2,
        walletId: request.destinationWalletId,
        counterpartyWalletId: request.sourceWalletId,
        direction: 'credit',
        amount: request.amount,
        signedUnits: request.amount,
        createdAt,
        previousHash: debit.eventHash,
      };
      const credit: RecoinTransferPosting = {
        ...creditWithoutHash,
        eventHash: hashPosting(creditWithoutHash),
      };
      candidate.postings.push(debit, credit);

      const receipt: RecoinTransferReceipt = {
        actorId: request.actorId,
        operation: 'transfer',
        idempotencyKeyHash,
        payloadHash,
        transactionId,
        sourceWalletId: request.sourceWalletId,
        destinationWalletId: request.destinationWalletId,
        amount: request.amount,
        debitPostingId,
        creditPostingId,
        status: 'committed',
        createdAt,
      };
      candidate.receipts.push(receipt);

      const candidateValidation = verifyRecoinTransferSnapshot(candidate);
      if (!candidateValidation.ok) {
        return {
          ok: false,
          code: 'integrity_failure',
          message: `Prepared transfer failed integrity validation: ${candidateValidation.errors.join('; ')}`,
        };
      }

      let commitResult: RecoinTransferCommitResult;
      try {
        commitResult = await durableCommit(cloneSnapshot(candidate), this.current.revision);
      } catch {
        this.recoveryRequired = true;
        return {
          ok: false,
          code: 'commit_ambiguous',
          message: 'Commit outcome is ambiguous. Reload durable state and retry the same idempotency key; do not submit a new key.',
        };
      }
      if (commitResult === 'failed') {
        return { ok: false, code: 'commit_failed', message: 'Durable primary commit failed; no in-memory transfer was applied.' };
      }
      if (commitResult === 'conflict') {
        this.recoveryRequired = true;
        return { ok: false, code: 'commit_conflict', message: 'Durable state revision changed before commit. Reload and verify the latest durable snapshot before retrying.' };
      }
      if (commitResult !== 'committed') {
        this.recoveryRequired = true;
        return {
          ok: false,
          code: 'commit_ambiguous',
          message: 'Commit outcome is not confirmed. Reload durable state and retry the same idempotency key; do not submit a new key.',
        };
      }

      this.current = candidate;
      return { ok: true, replay: false, receipt: { ...receipt } };
    });
  }
}
