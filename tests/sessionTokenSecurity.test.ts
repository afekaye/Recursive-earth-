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

test('signed application tokens preserve verified Supabase session binding', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  process.env.SESSION_SECRET = 'test-only-session-secret-with-more-than-32-characters';
  process.env.NODE_ENV = 'test';
  try {
    const claims = {
      ...validClaims(),
      authProvider: 'supabase' as const,
      externalAuthUserId: crypto.randomUUID(),
      externalAuthSessionId: crypto.randomUUID(),
    };
    const verified = verifySessionToken(signSessionToken(claims));
    assert.equal(verified?.authProvider, 'supabase');
    assert.equal(verified?.externalAuthUserId, claims.externalAuthUserId);
    assert.equal(verified?.externalAuthSessionId, claims.externalAuthSessionId);
    const invalid = signSessionToken({ ...claims, externalAuthSessionId: null });
    assert.equal(verifySessionToken(invalid), null);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});
