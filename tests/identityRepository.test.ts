import assert from 'node:assert/strict';
import test from 'node:test';
import { IdentityRepository } from '../server/identityRepository.ts';

const authId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const internalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('identity repository maps verified external Auth UUID to distinct internal identity UUID', async () => {
  const identity = { id: internalId, email: 'owner@example.test', role: 'owner' };
  const repo = new IdentityRepository(async (id) => id === authId ? internalId : null, (id) => id === internalId ? identity : null);
  const resolved = await repo.resolveVerifiedAuthIdentity({ authUserId: authId, email: 'OWNER@example.test' });
  assert.deepEqual(resolved, { internalIdentity: identity, externalAuthUserId: authId });
  assert.notEqual(resolved?.internalIdentity.id, resolved?.externalAuthUserId);
});

test('identity repository rejects missing mapping and never substitutes the Auth UUID', async () => {
  const repo = new IdentityRepository(async () => null, () => null);
  assert.equal(await repo.resolveVerifiedAuthIdentity({ authUserId: authId, email: 'owner@example.test' }), null);
});

test('identity repository rejects email mismatch, suspended accounts and malformed UUIDs', async () => {
  const identity = { id: internalId, email: 'owner@example.test', role: 'owner' };
  const lookup = (id: string) => id === internalId ? identity : null;
  const repo = new IdentityRepository(async () => internalId, lookup);
  assert.equal(await repo.resolveVerifiedAuthIdentity({ authUserId: authId, email: 'attacker@example.test' }), null);
  const suspended = new IdentityRepository(async () => internalId, () => ({ ...identity, role: 'suspended' }));
  assert.equal(await suspended.resolveVerifiedAuthIdentity({ authUserId: authId, email: identity.email }), null);
  assert.equal(await repo.resolveVerifiedAuthIdentity({ authUserId: 'not-a-uuid', email: identity.email }), null);
});
