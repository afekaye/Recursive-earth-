import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { signSessionToken, verifySessionToken } from '../server/security.ts';

const validClaims = () => ({
  uid: crypto.randomUUID(),
  email: 'owner@example.test',
  role: 'owner',
  sid: crypto.randomUUID(),
});

test('signed session tokens validate complete claims and signature', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  process.env.SESSION_SECRET = 'test-only-session-secret-with-more-than-32-characters';
  process.env.NODE_ENV = 'test';
  try {
    const token = signSessionToken(validClaims());
    assert.ok(verifySessionToken(token));
    assert.equal(verifySessionToken(token + 'tamper'), null);
    assert.equal(verifySessionToken('not-a-token'), null);
    assert.equal(verifySessionToken('x'.repeat(9000)), null);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});

test('signed session tokens reject invalid role, identity, email, sid and expiry claims', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  process.env.SESSION_SECRET = 'test-only-session-secret-with-more-than-32-characters';
  process.env.NODE_ENV = 'test';
  try {
    const cases = [
      { ...validClaims(), role: 'superuser' },
      { ...validClaims(), uid: '' },
      { ...validClaims(), email: 'not-an-email' },
      { ...validClaims(), sid: 'not-a-uuid' },
    ];
    for (const claims of cases) {
      assert.equal(verifySessionToken(signSessionToken(claims)), null);
    }
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});

test('production signing refuses missing or weak SESSION_SECRET', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    delete process.env.SESSION_SECRET;
    assert.throws(() => signSessionToken(validClaims()), /required in production/);
    process.env.SESSION_SECRET = 'too-short';
    assert.throws(() => signSessionToken(validClaims()), /at least 32 characters/);
    process.env.SESSION_SECRET = 'replace-with-a-long-random-secret-that-is-long-enough';
    assert.throws(() => signSessionToken(validClaims()), /at least 32 characters/);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});

test('signed application tokens preserve Supabase identity provenance without retaining an upstream session', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  process.env.SESSION_SECRET = 'test-only-session-secret-with-more-than-32-characters';
  process.env.NODE_ENV = 'test';
  try {
    const claims = {
      ...validClaims(),
      authProvider: 'supabase' as const,
      externalAuthUserId: crypto.randomUUID(),
      externalAuthSessionId: null,
    };
    const verified = verifySessionToken(signSessionToken(claims));
    assert.equal(verified?.authProvider, 'supabase');
    assert.equal(verified?.externalAuthUserId, claims.externalAuthUserId);
    assert.equal(verified?.externalAuthSessionId, null);
    const invalid = signSessionToken({ ...claims, externalAuthUserId: null });
    assert.equal(verifySessionToken(invalid), null);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});


test('session signing key rotation verifies the previous key temporarily but signs only with the active key', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousRotationKey = process.env.SESSION_SECRET_PREVIOUS;
  const previousEnv = process.env.NODE_ENV;
  const oldKey = 'old-session-signing-key-with-at-least-32-characters';
  const newKey = 'new-session-signing-key-with-at-least-32-characters';
  process.env.NODE_ENV = 'production';
  try {
    delete process.env.SESSION_SECRET_PREVIOUS;
    process.env.SESSION_SECRET = oldKey;
    const oldToken = signSessionToken(validClaims());
    assert.ok(verifySessionToken(oldToken));

    process.env.SESSION_SECRET = newKey;
    process.env.SESSION_SECRET_PREVIOUS = oldKey;
    assert.ok(verifySessionToken(oldToken), 'previous key should verify during the rotation window');
    const newToken = signSessionToken(validClaims());
    assert.ok(verifySessionToken(newToken), 'new tokens should verify with the active key');

    delete process.env.SESSION_SECRET_PREVIOUS;
    assert.equal(verifySessionToken(oldToken), null, 'retired key must stop verifying after the overlap window');
    assert.ok(verifySessionToken(newToken), 'retiring the previous key must not invalidate new tokens');

    process.env.SESSION_SECRET_PREVIOUS = newKey;
    assert.equal(verifySessionToken(newToken), null, 'duplicate active and previous keys must fail closed');
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousRotationKey === undefined) delete process.env.SESSION_SECRET_PREVIOUS;
    else process.env.SESSION_SECRET_PREVIOUS = previousRotationKey;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});
