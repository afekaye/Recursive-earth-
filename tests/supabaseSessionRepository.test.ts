import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { SupabaseSessionRepository, type SupabaseRpcClient } from '../server/supabaseSessionRepository.ts';

const identityId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const authUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const authSessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function mockClient(handler: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> | { data: unknown; error: unknown }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client: SupabaseRpcClient = {
    async rpc(name, args) {
      calls.push({ name, args });
      return handler(name, args);
    },
  };
  return { client, calls };
}

function input(provider: 'local' | 'supabase' = 'supabase') {
  return {
    sid: crypto.randomUUID(),
    userId: identityId,
    token: 'never-send-this-bearer-token',
    expiresAt: Date.now() + 60_000,
    authProvider: provider,
    externalAuthUserId: provider === 'supabase' ? authUserId : null,
    externalAuthSessionId: provider === 'supabase' ? authSessionId : null,
  } as const;
}

test('Supabase adapter resolves only valid UUIDs through the dedicated RPC', async () => {
  const { client, calls } = mockClient((name) => ({
    data: name === 're_recursive_earth_resolve_identity' ? identityId : null,
    error: null,
  }));
  const repo = new SupabaseSessionRepository(client);
  assert.equal(await repo.resolveInternalIdentityId(authUserId), identityId);
  assert.equal(await repo.resolveInternalIdentityId('not-a-uuid'), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 're_recursive_earth_resolve_identity');
});

test('issue sends a SHA-256 fingerprint and never sends the bearer token', async () => {
  const session = input();
  const { client, calls } = mockClient(() => ({ data: true, error: null }));
  const repo = new SupabaseSessionRepository(client);
  assert.equal(await repo.issue(session), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 're_recursive_earth_session_issue');
  assert.equal(calls[0].args.p_token_sha256, crypto.createHash('sha256').update(session.token).digest('hex'));
  assert.equal(JSON.stringify(calls[0].args).includes(session.token), false);
  assert.equal(calls[0].args.p_identity_id, identityId);
  assert.equal(calls[0].args.p_external_auth_user_id, authUserId);
  assert.equal(calls[0].args.p_external_auth_session_id, authSessionId);
});

test('authorize and revoke call distinct RPCs with the exact token fingerprint', async () => {
  const session = input();
  const { client, calls } = mockClient(() => ({ data: true, error: null }));
  const repo = new SupabaseSessionRepository(client);
  assert.equal(await repo.authorize(session), true);
  assert.equal(await repo.revoke(session), true);
  assert.equal(calls[0].name, 're_recursive_earth_session_authorize');
  assert.equal(calls[1].name, 're_recursive_earth_session_revoke');
  const fingerprint = crypto.createHash('sha256').update(session.token).digest('hex');
  assert.equal(calls[0].args.p_token_sha256, fingerprint);
  assert.equal(calls[1].args.p_token_sha256, fingerprint);
});

test('Supabase-origin app session accepts a verified user UUID without retaining Auth session ID', async () => {
  const session = { ...input(), externalAuthSessionId: null };
  const { client, calls } = mockClient(() => ({ data: true, error: null }));
  const repo = new SupabaseSessionRepository(client);
  assert.equal(await repo.issue(session), true);
  assert.equal(calls[0].args.p_external_auth_user_id, authUserId);
  assert.equal(calls[0].args.p_external_auth_session_id, null);
});

test('revoke by verified Auth session uses the external Auth UUID, not the internal identity UUID', async () => {
  const { client, calls } = mockClient(() => ({ data: 3, error: null }));
  const repo = new SupabaseSessionRepository(client);
  assert.notEqual(identityId, authUserId, 'fixture must model distinct internal and external identities');
  assert.equal(await repo.revokeExternalAuthSession(authUserId, authSessionId), 3);
  assert.equal(calls[0].name, 're_recursive_earth_session_revoke_auth_session');
  assert.deepEqual(calls[0].args, {
    p_external_auth_user_id: authUserId,
    p_external_auth_session_id: authSessionId,
  });
  assert.equal(calls[0].args.p_external_auth_user_id === identityId, false);
  assert.equal(await repo.revokeExternalAuthSession('bad', authSessionId), 0);
  assert.equal(calls.length, 1);
});

test('adapter fails closed on RPC errors, malformed data, and invalid session inputs', async () => {
  const session = input();
  const { client } = mockClient(() => ({ data: true, error: new Error('RPC unavailable') }));
  const repo = new SupabaseSessionRepository(client);
  assert.equal(await repo.issue(session), false);
  assert.equal(await repo.authorize(session), false);
  assert.equal(await repo.revoke(session), false);
  assert.equal(await repo.revokeExternalAuthSession(authUserId, authSessionId), 0);
  assert.equal(await repo.issue({ ...session, expiresAt: Date.now() - 1 }), false);
  assert.equal(await repo.issue({ ...session, externalAuthUserId: null }), false);
  assert.equal(await repo.issue({ ...session, authProvider: 'local', externalAuthUserId: null, externalAuthSessionId: null }), false);
});


test('provider outage fails closed and a later healthy RPC can recover without process restart', async () => {
  const session = input();
  let unavailable = true;
  const { client, calls } = mockClient(() => {
    if (unavailable) throw new Error('temporary provider outage');
    return { data: true, error: null };
  });
  const repo = new SupabaseSessionRepository(client);

  assert.equal(await repo.issue(session), false, 'outage must not report a session as persisted');
  assert.equal(await repo.authorize(session), false, 'outage must not authorize a session');
  unavailable = false;
  assert.equal(await repo.issue(session), true, 'a later healthy provider response should recover');
  assert.equal(await repo.authorize(session), true, 'authorization should resume after provider recovery');
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.name === 're_recursive_earth_session_issue' || call.name === 're_recursive_earth_session_authorize'));
});
