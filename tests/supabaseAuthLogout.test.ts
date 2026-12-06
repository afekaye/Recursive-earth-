import assert from 'node:assert/strict';
import test from 'node:test';
import { revokeTemporarySupabaseLoginSession, type SupabaseAuthAdminSignOutClient } from '../server/supabaseAuthLogout.ts';

const accessToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature';

test('temporary Supabase login session is revoked with local scope only', async () => {
  const calls: Array<{ jwt: string; scope: string }> = [];
  const client: SupabaseAuthAdminSignOutClient = {
    auth: { admin: { async signOut(jwt, scope) { calls.push({ jwt, scope }); return { data: null, error: null }; } } },
  };
  assert.equal(await revokeTemporarySupabaseLoginSession(client, accessToken), true);
  assert.deepEqual(calls, [{ jwt: accessToken, scope: 'local' }]);
});

test('temporary Supabase login session revocation fails closed on errors', async () => {
  const client: SupabaseAuthAdminSignOutClient = {
    auth: { admin: { async signOut() { return { data: null, error: new Error('Auth API unavailable') }; } } },
  };
  assert.equal(await revokeTemporarySupabaseLoginSession(client, accessToken), false);
  assert.equal(await revokeTemporarySupabaseLoginSession(null, accessToken), false);
  assert.equal(await revokeTemporarySupabaseLoginSession(client, 'not-a-jwt'), false);
  const throwingClient: SupabaseAuthAdminSignOutClient = {
    auth: { admin: { async signOut() { throw new Error('network failure'); } } },
  };
  assert.equal(await revokeTemporarySupabaseLoginSession(throwingClient, accessToken), false);
});
