import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Owner archive proof flow is bound to verified local or Supabase session context', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(source, /const OWNER_SESSION_CONTEXT = Symbol\\(/);
  assert.match(source, /\\[OWNER_SESSION_CONTEXT\\]\\?: TrustedOwnerSessionContext/);
  assert.match(source, /function attachTrustedOwnerSessionContext\\(/);
  assert.match(source, /Object\\.freeze\\(context\\)/);
  assert.match(source, /provider: 'local_hmac_session'/);
  assert.match(source, /provider: 'supabase_verified_session'/);
  assert.match(source, /attachTrustedOwnerSessionContext\\(\\s*req,\\s*trustedContext\\.provider/);
  assert.match(source, /authorizeAndIssueOwnerProof\\(/);
  assert.match(source, /revalidateAndConsumeOwnerProof\\(/);
  assert.match(source, /ownerSessionAdapterDependencies\\(\\)/);
  assert.match(source, /getCurrentUser: \\(internalUserId\\) => store\\.getUserById\\(internalUserId\\)/);
  assert.match(source, /isSessionRevoked: \\(sessionId\\) => store\\.isSessionRevoked\\(sessionId\\)/);
  assert.match(source, /resolveInternalIdentityId\\(sb as never, verifiedAuthUserId\\)/);
});
test('client request data is not used to construct trusted Owner archive context', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const helperStart = source.indexOf('function attachTrustedOwnerSessionContext(');
  const helperEnd = source.indexOf('/**\n * Application-side adapter entry point', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = source.slice(helperStart, helperEnd);
  assert.doesNotMatch(helper, /req\.(?:body|headers|cookies|query)/);
});
