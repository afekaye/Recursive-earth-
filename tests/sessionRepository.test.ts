import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionRepository } from '../server/sessionRepository.ts';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-session-repository-'));
  return { dir, file: path.join(dir, 'sessions.json'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function sessionInput(token = 'opaque-bearer-token') {
  return {
    sid: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    token,
    expiresAt: Date.now() + 60_000,
    authProvider: 'local' as const,
  };
}

test('session repository persists only token fingerprints and survives restart', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const session = sessionInput();
    assert.equal(repo.issue(session), true);
    assert.equal(repo.authorize(session), true);
    const raw = fs.readFileSync(box.file, 'utf8');
    assert.equal(raw.includes(session.token), false, 'raw bearer token must never be persisted');
    assert.ok(raw.includes(crypto.createHash('sha256').update(session.token).digest('hex')));
    const restarted = new SessionRepository(box.file);
    assert.equal(restarted.authorize(session), true);
    assert.equal(restarted.getStatus().active, 1);
  } finally { box.cleanup(); }
});

test('session repository rejects token substitution, identity substitution and expiry', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const session = sessionInput();
    assert.equal(repo.issue(session), true);
    assert.equal(repo.authorize(session), true);
    assert.equal(repo.authorize({ ...session, token: 'different-token' }), false);
    assert.equal(repo.authorize({ ...session, userId: crypto.randomUUID() }), false);
    assert.equal(repo.authorize({ ...session, expiresAt: Date.now() - 1 }), false);
  } finally { box.cleanup(); }
});

test('revocation is durable and cannot be undone by re-adopting the same session', () => {
  const box = sandbox();
  try {
    const session = sessionInput();
    const repo = new SessionRepository(box.file);
    assert.equal(repo.issue(session), true);
    assert.equal(repo.revoke(session.sid), true);
    const restarted = new SessionRepository(box.file);
    assert.equal(restarted.isRevoked(session.sid), true);
    assert.equal(restarted.authorize(session), false);
  } finally { box.cleanup(); }
});

test('corrupt session storage fails closed instead of silently resetting', () => {
  const box = sandbox();
  try {
    fs.writeFileSync(box.file, '{truncated', 'utf8');
    assert.throws(
      () => new SessionRepository(box.file),
      /authentication is blocked/
    );
  } finally { box.cleanup(); }
});

test('session ID collisions are rejected', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const session = sessionInput();
    assert.equal(repo.issue(session), true);
    assert.throws(() => repo.create({
      sid: session.sid,
      userId: session.userId,
      tokenSha256: crypto.createHash('sha256').update('x').digest('hex'),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local',
      externalAuthUserId: null,
      externalAuthSessionId: null,
    }), /already exists/);
  } finally { box.cleanup(); }
});

test('Supabase sessions retain the verified external Auth UUID binding', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const session = { ...sessionInput(), authProvider: 'supabase' as const, externalAuthUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', externalAuthSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
    assert.equal(repo.issue(session), true);
    assert.equal(repo.authorize(session), true);
    assert.equal(repo.authorize({ ...session, externalAuthUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }), false);
    assert.equal(repo.authorize({ ...session, authProvider: 'local', externalAuthUserId: null, externalAuthSessionId: null }), false);
  } finally { box.cleanup(); }
});

test('Supabase credential verification creates an independent app session without an upstream session ID', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const session = {
      ...sessionInput(),
      authProvider: 'supabase' as const,
      externalAuthUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      externalAuthSessionId: null,
    };
    assert.equal(repo.issue(session), true);
    assert.equal(repo.authorize(session), true);
    const restarted = new SessionRepository(box.file);
    assert.equal(restarted.authorize(session), true);
  } finally { box.cleanup(); }
});

test('Supabase logout revokes every access token for the same Auth session', () => {
  const box = sandbox();
  try {
    const repo = new SessionRepository(box.file);
    const common = {
      userId: crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'supabase' as const,
      externalAuthUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      externalAuthSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    };
    assert.equal(repo.issue({ ...common, sid: crypto.randomUUID(), token: 'access-token-one' }), true);
    assert.equal(repo.issue({ ...common, sid: crypto.randomUUID(), token: 'access-token-two' }), true);
    assert.equal(repo.revokeExternalAuthSession(common.externalAuthSessionId), 2);
    assert.equal(repo.isExternalAuthSessionRevoked(common.externalAuthSessionId), true);
    assert.equal(repo.authorize({ ...common, sid: crypto.randomUUID(), token: 'refreshed-access-token' }), false, 'refreshing an access token must not revive a revoked Auth session');
    const restarted = new SessionRepository(box.file);
    assert.equal(restarted.isExternalAuthSessionRevoked(common.externalAuthSessionId), true);
  } finally { box.cleanup(); }
});

test('unknown sessions fail closed unless temporary legacy adoption is explicitly enabled', () => {
  const box = sandbox();
  const previous = process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
  try {
    delete process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
    const session = sessionInput();
    const repo = new SessionRepository(box.file);
    assert.equal(repo.authorize(session), false);
    process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION = 'true';
    assert.equal(repo.authorize(session), true);
    assert.equal(new SessionRepository(box.file).authorize(session), true);
  } finally {
    if (previous === undefined) delete process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
    else process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION = previous;
    box.cleanup();
  }
});

test('deleting session persistence cannot revive a previously revoked token', () => {
  const box = sandbox();
  const previous = process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
  try {
    delete process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
    const session = sessionInput();
    const repo = new SessionRepository(box.file);
    assert.equal(repo.issue(session), true);
    assert.equal(repo.revoke(session.sid), true);
    fs.rmSync(box.file, { force: true });
    const afterLoss = new SessionRepository(box.file);
    assert.equal(afterLoss.authorize(session), false);
  } finally {
    if (previous === undefined) delete process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION;
    else process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION = previous;
    box.cleanup();
  }
});
