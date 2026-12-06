import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { revokeTemporarySupabaseLoginSession } from '../server/supabaseAuthLogout.ts';

const accessToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJsb2NhbC1hdXRoLWNvbnRyYWN0Iiwic2Vzc2lvbl9pZCI6ImFhYWFhYWFhLWFhYWEtNGFhYS04YWFhLWFhYWFhYWFhYWFhYSJ9.signature';
const serviceRoleKey = 'contract-test-service-role-key-never-valid-outside-this-test';

test('pinned Supabase SDK sends Admin signOut to the local logout endpoint with the verified JWT', async () => {
  const requests: Array<{ url: string; method: string; authorization: string | null; apikey: string | null }> = [];
  const client = createClient('https://auth-contract.invalid', serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        requests.push({
          url,
          method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
          authorization: headers.get('authorization'),
          apikey: headers.get('apikey'),
        });
        return new Response(null, { status: 204 });
      },
    },
  });

  assert.equal(await revokeTemporarySupabaseLoginSession(client, accessToken), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://auth-contract.invalid/auth/v1/logout?scope=local');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].authorization, `Bearer ${accessToken}`);
  assert.equal(requests[0].apikey, serviceRoleKey);
});

test('pinned Supabase SDK contract propagates a provider rejection as failed revocation', async () => {
  const client = createClient('https://auth-contract.invalid', serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async () => new Response(JSON.stringify({ message: 'session not found', code: 'session_not_found' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    },
  });
  assert.equal(await revokeTemporarySupabaseLoginSession(client, accessToken), false);
});
