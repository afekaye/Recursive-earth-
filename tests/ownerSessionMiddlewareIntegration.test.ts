import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Owner archive adapter context is symbol-bound and created only by verified middleware', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(source, /const OWNER_SESSION_CONTEXT = Symbol\(/);
  assert.match(source, /\[OWNER_SESSION_CONTEXT\]\?: TrustedOwnerSessionContext/);
  assert.match(source, /function attachTrustedOwnerSessionContext\(/);
  assert.match(source, /Object\.freeze\(context\)/);

  const localStart = source.indexOf('if (payload)');
  const supabaseStart = source.indexOf('// Fallback: Verify Supabase Auth Access JWT server-side');
  const incidentStart = source.indexOf('const incident', supabaseStart);
  assert.ok(localStart >= 0 && supabaseStart > localStart && incidentStart > supabaseStart);
  const local = source.slice(localStart, supabaseStart);
  const supabase = source.slice(supabaseStart, incidentStart);
  assert.match(local, /attachTrustedOwnerSessionContext\(req, 'local_hmac_session', user\.id, payload\.sid\)/);
  assert.match(supabase, /attachTrustedOwnerSessionContext\(/);
  assert.match(supabase, /sbIdentity\.authUserId/);
  assert.match(source, /authorizeOwnerArchiveSession\(context, scope/);
  assert.match(source, /getCurrentUser: \(internalUserId\) => store\.getUserById\(internalUserId\)/);
  assert.match(source, /isSessionRevoked: \(sessionId\) => store\.isSessionRevoked\(sessionId\)/);
  assert.match(source, /resolveInternalIdentityId\(sb as never, verifiedAuthUserId\)/);
});

test('client request data is not used to construct trusted Owner archive context', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const helperStart = source.indexOf('function attachTrustedOwnerSessionContext(');
  const helperEnd = source.indexOf('/**\n * Application-side adapter entry point', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = source.slice(helperStart, helperEnd);
  assert.doesNotMatch(helper, /req\.(?:body|headers|cookies|query)/);
});
