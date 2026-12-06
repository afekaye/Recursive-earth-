import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveInternalIdentityId } from '../server/supabaseIdentityResolver.ts';

const authUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const internalIdentityId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function client(handler: () => Promise<{ data: unknown; error: unknown }> | { data: unknown; error: unknown }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    value: {
      async rpc(name: string, args: Record<string, unknown>) {
        calls.push({ name, args });
        return handler();
      },
    },
  };
}

test('dedicated identity resolver maps only a verified Auth UUID through the narrow RPC', async () => {
  const mock = client(() => ({ data: internalIdentityId, error: null }));
  assert.equal(await resolveInternalIdentityId(mock.value as never, authUserId), internalIdentityId);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].name, 're_recursive_earth_resolve_identity');
  assert.deepEqual(mock.calls[0].args, { p_external_auth_user_id: authUserId });
});

test('identity resolver rejects malformed Auth UUIDs without making an RPC call', async () => {
  const mock = client(() => ({ data: internalIdentityId, error: null }));
  assert.equal(await resolveInternalIdentityId(mock.value as never, 'not-a-uuid'), null);
  assert.equal(mock.calls.length, 0);
});

test('identity resolver fails closed on RPC errors and malformed identity responses', async () => {
  const failed = client(() => ({ data: internalIdentityId, error: new Error('denied') }));
  assert.equal(await resolveInternalIdentityId(failed.value as never, authUserId), null);
  const malformed = client(() => ({ data: 'not-a-uuid', error: null }));
  assert.equal(await resolveInternalIdentityId(malformed.value as never, authUserId), null);
  const thrown = client(() => { throw new Error('provider unavailable'); });
  assert.equal(await resolveInternalIdentityId(thrown.value as never, authUserId), null);
});
