/**
 * Synthetic tests for durable session revocation and credential-generation changes.
 *
 * This model uses a separate durable auth ledger to express the required
 * cross-restart contract. It is not RecursiveEarthStore, a JWT implementation,
 * a production revocation service, or proof that the repository currently
 * provides an independent revocation authority.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type TokenClaims = {
  sid: string;
  uid: string;
  authVersion: number;
  exp: number;
};

type AuthSnapshot = {
  generation: number;
  revoked: Array<{ sid: string; expiresAt: number }>;
  userVersions: Record<string, number>;
  passwordHashes: Record<string, string>;
};

class AuthLedgerAdapter {
  durable: AuthSnapshot = {
    generation: 0,
    revoked: [],
    userVersions: { userA: 0 },
    passwordHashes: { userA: 'old-hash' },
  };
  failNextCommit = false;
  commitCount = 0;

  commit(candidate: AuthSnapshot): void {
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('auth-ledger-commit-failed');
    }
    this.durable = structuredClone(candidate);
    this.commitCount += 1;
  }

  read(): AuthSnapshot {
    return structuredClone(this.durable);
  }
}

type CommitResult =
  | { status: 'committed'; generation: number }
  | { status: 'not_committed'; error: string };

class SessionAuthorityModel {
  private readonly locallyDenied = new Set<string>();
  private snapshot: AuthSnapshot;

  constructor(private readonly ledger: AuthLedgerAdapter) {
    this.snapshot = ledger.read();
  }

  issueClaims(sid: string, uid: string, exp: number): TokenClaims {
    return {
      sid,
      uid,
      authVersion: this.snapshot.userVersions[uid] ?? 0,
      exp,
    };
  }

  verify(claims: TokenClaims, now: number): boolean {
    if (!claims.sid || !claims.uid || claims.exp <= now) return false;
    if (this.locallyDenied.has(claims.sid)) return false;
    const current = this.ledger.read();
    if (current.revoked.some((entry) => entry.sid === claims.sid && entry.expiresAt > now)) {
      return false;
    }
    return claims.authVersion === (current.userVersions[claims.uid] ?? 0);
  }

  async revokeSession(sid: string, expiresAt: number): Promise<CommitResult> {
    // Deny immediately in this process, even while durable commit is pending.
    this.locallyDenied.add(sid);
    const candidate = this.ledger.read();
    if (candidate.revoked.some((entry) => entry.sid === sid)) {
      return { status: 'committed', generation: candidate.generation };
    }
    candidate.revoked.push({ sid, expiresAt });
    candidate.generation += 1;
    try {
      this.ledger.commit(candidate);
      this.snapshot = candidate;
      return { status: 'committed', generation: candidate.generation };
    } catch (error) {
      return {
        status: 'not_committed',
        error: error instanceof Error ? error.message : 'unknown',
      };
    }
  }

  async retireExpiredRevocations(now: number): Promise<CommitResult> {
    const candidate = this.ledger.read();
    const retained = candidate.revoked.filter((entry) => entry.expiresAt > now);
    if (retained.length === candidate.revoked.length) {
      return { status: 'committed', generation: candidate.generation };
    }
    candidate.revoked = retained;
    candidate.generation += 1;
    try {
      this.ledger.commit(candidate);
      this.snapshot = candidate;
      return { status: 'committed', generation: candidate.generation };
    } catch (error) {
      return {
        status: 'not_committed',
        error: error instanceof Error ? error.message : 'unknown',
      };
    }
  }

  async changePassword(uid: string, newPasswordHash: string): Promise<CommitResult> {
    const candidate = this.ledger.read();
    candidate.passwordHashes[uid] = newPasswordHash;
    candidate.userVersions[uid] = (candidate.userVersions[uid] ?? 0) + 1;
    candidate.generation += 1;
    try {
      this.ledger.commit(candidate);
      this.snapshot = candidate;
      return { status: 'committed', generation: candidate.generation };
    } catch (error) {
      return {
        status: 'not_committed',
        error: error instanceof Error ? error.message : 'unknown',
      };
    }
  }
}

function logoutHttpStatus(result: CommitResult): number {
  return result.status === 'committed' ? 200 : 503;
}

test('committed SID revocation survives a fresh authority instance with the same signing context', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const claims = authority.issueClaims('sid-1', 'userA', 50_000);
  assert.equal(authority.verify(claims, 1_000), true);

  const result = await authority.revokeSession(claims.sid, claims.exp);
  assert.equal(result.status, 'committed');
  assert.equal(logoutHttpStatus(result), 200);

  const restarted = new SessionAuthorityModel(ledger);
  assert.equal(restarted.verify(claims, 1_001), false);
  assert.equal(restarted.verify(restarted.issueClaims('sid-2', 'userA', 50_000), 1_001), true);
});

test('failed SID revocation is not acknowledged as logout success and remains denied in-process', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const claims = authority.issueClaims('sid-fail', 'userA', 50_000);
  ledger.failNextCommit = true;

  const result = await authority.revokeSession(claims.sid, claims.exp);
  assert.equal(result.status, 'not_committed');
  assert.equal(logoutHttpStatus(result), 503);
  assert.equal(authority.verify(claims, 1_000), false);
  assert.equal(ledger.read().revoked.length, 0);
});

test('duplicate SID revocation is idempotent and does not append duplicate tombstones', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const first = await authority.revokeSession('sid-duplicate', 50_000);
  const commitsAfterFirst = ledger.commitCount;
  const second = await authority.revokeSession('sid-duplicate', 50_000);

  assert.equal(first.status, 'committed');
  assert.equal(second.status, 'committed');
  assert.equal(ledger.read().revoked.filter((entry) => entry.sid === 'sid-duplicate').length, 1);
  assert.equal(ledger.commitCount, commitsAfterFirst);
});

test('committed password change advances auth generation and invalidates earlier tokens after restart', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const oldClaims = authority.issueClaims('sid-before-password-change', 'userA', 50_000);

  const result = await authority.changePassword('userA', 'new-hash');
  assert.equal(result.status, 'committed');

  const restarted = new SessionAuthorityModel(ledger);
  assert.equal(restarted.verify(oldClaims, 1_000), false);
  assert.equal(restarted.issueClaims('sid-after-password-change', 'userA', 50_000).authVersion, 1);
});

test('failed password change preserves the previous credential and auth generation', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const existingClaims = authority.issueClaims('sid-existing', 'userA', 50_000);
  ledger.failNextCommit = true;

  const result = await authority.changePassword('userA', 'uncommitted-hash');
  assert.equal(result.status, 'not_committed');
  assert.equal(ledger.read().passwordHashes.userA, 'old-hash');
  assert.equal(ledger.read().userVersions.userA, 0);
  assert.equal(authority.verify(existingClaims, 1_000), true);
});

test('revocation tombstones are retained until token expiry, then can be retired durably', async () => {
  const ledger = new AuthLedgerAdapter();
  const authority = new SessionAuthorityModel(ledger);
  const claims = authority.issueClaims('sid-expiring', 'userA', 5_000);
  await authority.revokeSession(claims.sid, claims.exp);

  await authority.retireExpiredRevocations(4_999);
  assert.equal(ledger.read().revoked.length, 1);

  const retired = await authority.retireExpiredRevocations(5_000);
  assert.equal(retired.status, 'committed');
  assert.equal(ledger.read().revoked.length, 0);
  assert.equal(authority.verify(claims, 5_000), false);
});
