import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Owner archive proof flow is bound to verified local or Supabase session context', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('const OWNER_SESSION_CONTEXT = Symbol('));
  assert.ok(source.includes('[OWNER_SESSION_CONTEXT]?: TrustedOwnerSessionContext'));
  assert.ok(source.includes('function attachTrustedOwnerSessionContext('));
  assert.ok(source.includes('Object.freeze(context)'));
  assert.ok(source.includes("provider: 'local_hmac_session'"));
  assert.ok(source.includes("provider: 'supabase_verified_session'"));
  assert.ok(source.includes('attachTrustedOwnerSessionContext(\n      req,\n      trustedContext.provider'));
  assert.ok(source.includes('authorizeAndIssueOwnerProof('));
  assert.ok(source.includes('revalidateAndConsumeOwnerProof('));
  assert.ok(source.includes('ownerSessionAdapterDependencies()'));
  assert.ok(source.includes('getCurrentUser: (internalUserId) => store.getUserById(internalUserId)'));
  assert.ok(source.includes('isSessionRevoked: (sessionId) => store.isSessionRevoked(sessionId)'));
  assert.ok(source.includes('resolveInternalIdentityId(sb as never, verifiedAuthUserId)'));
});
test('client request data is not used to construct trusted Owner archive context', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const helperStart = source.indexOf('function attachTrustedOwnerSessionContext(');
  const helperEnd = source.indexOf('/**\n * Application-side adapter entry point', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = source.slice(helperStart, helperEnd);
  assert.doesNotMatch(helper, /req\.(?:body|headers|cookies|query)/);
});
