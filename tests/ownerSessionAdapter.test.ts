import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeOwnerArchiveSession,
  type OwnerArchiveScope,
  type OwnerSessionAdapterDependencies,
  type TrustedOwnerSessionContext,
} from '../server/receiptArchive/ownerSessionAdapter.ts';

const NOW = 1_800_000_000_000;
const scope: OwnerArchiveScope = {
  operation: 'snapshot.create',
  archiveId: 'archive-main',
  generation: 7,
  manifestSha256: 'a'.repeat(64),
  expiresAtMs: NOW + 30_000,
  nonce: 'nonce-7',
  authorizationId: 'authz-7',
};
const local: TrustedOwnerSessionContext = {
  provider: 'local_hmac_session',
  internalUserId: 'owner-1',
  sessionId: 'local-session-digest',
};
const supabase: TrustedOwnerSessionContext = {
  provider: 'supabase_verified_session',
  internalUserId: 'owner-1',
  sessionId: 'stable-supabase-session-digest',
  verifiedAuthUserId: 'auth-uuid-1',
};

function deps(overrides: Partial<OwnerSessionAdapterDependencies> = {}): OwnerSessionAdapterDependencies {
  return {
    getCurrentUser: (id) => ({ id, role: 'owner' }),
    isSessionRevoked: () => false,
    resolveSupabaseIdentity: () => 'owner-1',
    now: () => NOW,
    ...overrides,
  };
}

test('authorizes a current local Owner and returns a domain-separated session binding', async () => {
  const result = await authorizeOwnerArchiveSession(local, scope, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.principalId, 'owner-1');
  assert.equal(result.provider, 'local_hmac_session');
  assert.match(result.sessionBindingSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.manifestSha256, 'a'.repeat(64));
  assert.equal(result.expiresAtMs, scope.expiresAtMs);
});

test('rejects non-Owner after reloading the current user record', async () => {
  const result = await authorizeOwnerArchiveSession(local, scope, deps({
    getCurrentUser: (id) => ({ id, role: 'steward' }),
  }));
  assert.deepEqual(result, { ok: false, reason: 'not_owner' });
});

test('rejects a session revoked after initial middleware authentication', async () => {
  const result = await authorizeOwnerArchiveSession(local, scope, deps({
    isSessionRevoked: () => true,
  }));
  assert.deepEqual(result, { ok: false, reason: 'session_revoked' });
});

test('rejects missing user and mismatched current user identity', async () => {
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, scope, deps({ getCurrentUser: () => null })),
    { ok: false, reason: 'user_unavailable' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, scope, deps({ getCurrentUser: () => ({ id: 'other', role: 'owner' }) })),
    { ok: false, reason: 'user_unavailable' }
  );
});

test('requires verified Supabase provenance and canonical UUID mapping', async () => {
  assert.deepEqual(
    await authorizeOwnerArchiveSession(supabase, scope, deps({ resolveSupabaseIdentity: undefined })),
    { ok: false, reason: 'identity_unavailable' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(supabase, scope, deps({ resolveSupabaseIdentity: () => null })),
    { ok: false, reason: 'identity_unavailable' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(supabase, scope, deps({ resolveSupabaseIdentity: () => 'different-user' })),
    { ok: false, reason: 'identity_mismatch' }
  );
  assert.equal((await authorizeOwnerArchiveSession(supabase, scope, deps())).ok, true);
});

test('rejects mixed or downgraded provider provenance', async () => {
  assert.deepEqual(
    await authorizeOwnerArchiveSession({ ...local, verifiedAuthUserId: 'auth-uuid-1' }, scope, deps()),
    { ok: false, reason: 'invalid_context' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession({ ...supabase, verifiedAuthUserId: '' }, scope, deps()),
    { ok: false, reason: 'identity_unavailable' }
  );
});

test('rejects expired, excessive and malformed archive scopes', async () => {
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, { ...scope, expiresAtMs: NOW }, deps()),
    { ok: false, reason: 'expired_or_excessive_scope' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, { ...scope, expiresAtMs: NOW + 60_001 }, deps()),
    { ok: false, reason: 'expired_or_excessive_scope' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, { ...scope, manifestSha256: 'not-a-digest' }, deps()),
    { ok: false, reason: 'invalid_scope' }
  );
});

test('session binding differs across provider and session identities', async () => {
  const a = await authorizeOwnerArchiveSession(local, scope, deps());
  const b = await authorizeOwnerArchiveSession({ ...local, sessionId: 'another-session' }, scope, deps());
  const c = await authorizeOwnerArchiveSession(supabase, scope, deps());
  assert.equal(a.ok && b.ok && c.ok, true);
  if (a.ok && b.ok && c.ok) {
    assert.notEqual(a.sessionBindingSha256, b.sessionBindingSha256);
    assert.notEqual(a.sessionBindingSha256, c.sessionBindingSha256);
  }
});

test('fails closed when the current user lookup or revocation store is unavailable', async () => {
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, scope, deps({
      getCurrentUser: () => { throw new Error('store unavailable'); },
    })),
    { ok: false, reason: 'user_unavailable' }
  );
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, scope, deps({
      isSessionRevoked: () => { throw new Error('revocation store unavailable'); },
    })),
    { ok: false, reason: 'session_state_unavailable' }
  );
});


test('expired consumed proof may be acknowledged only after the caller opts into receipt-only revalidation', async () => {
  const expiredScope = { ...scope, expiresAtMs: NOW - 10_000 };
  assert.deepEqual(
    await authorizeOwnerArchiveSession(local, expiredScope, deps()),
    { ok: false, reason: 'expired_or_excessive_scope' },
  );
  const acknowledgement = await authorizeOwnerArchiveSession(
    local,
    expiredScope,
    deps(),
    { allowExpiredConsumedAcknowledgement: true },
  );
  assert.equal(acknowledgement.ok, true);
  if (acknowledgement.ok) {
    assert.equal(acknowledgement.expiresAtMs, expiredScope.expiresAtMs,
      'revalidation preserves the original proof expiry in the canonical payload');
  }
  assert.deepEqual(
    await authorizeOwnerArchiveSession(
      { ...local, internalUserId: 'non-owner' },
      expiredScope,
      deps({ getCurrentUser: (id) => ({ id, role: 'steward' }) }),
      { allowExpiredConsumedAcknowledgement: true },
    ),
    { ok: false, reason: 'not_owner' },
  );
});
