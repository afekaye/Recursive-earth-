import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IdentitySessionRepository } from '../server/identitySessionRepository.ts';

const ownerId = '10000000-0000-4000-8000-000000000001';
const otherId = '10000000-0000-4000-8000-000000000002';
const sid = '20000000-0000-4000-8000-000000000001';
const passwordHash = `scrypt$${'a'.repeat(32)}$${'b'.repeat(128)}`;

test('identity credentials migrate once into a separate journaled persistence file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-identity-repository-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  try {
    const legacy = {
      owner_email: 'owner@example.com', owner_claimed: true,
      users: [
        { id: ownerId, email: 'owner@example.com', password_hash: passwordHash },
        { id: otherId, email: 'love@example.com', password_hash: null },
      ],
    };
    const repository = new IdentitySessionRepository({ filePath: file, legacy });
    assert.equal(repository.getCredential(ownerId)?.password_hash, passwordHash);
    assert.equal(repository.getOwnerIdentity().claimed, true);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(stored.accounts.length, 2);
    assert.equal(Object.hasOwn(stored, 'policies'), false);
    assert.equal(Object.hasOwn(stored, 'sectors'), false);
    assert.equal(fs.existsSync(`${file}.last-good`), true);
    assert.equal(repository.getStatus().accounts, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('session creation, restart hydration and revocation are durable and identity-bound', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-session-repository-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  const legacy = {
    owner_email: 'owner@example.com', owner_claimed: true,
    users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }],
  };
  try {
    const first = new IdentitySessionRepository({ filePath: file, legacy });
    const issued = new Date().toISOString();
    const expires = new Date(Date.now() + 60_000).toISOString();
    first.createSession(ownerId, sid, issued, expires);
    assert.equal(first.isSessionActive(sid, ownerId), true);
    assert.equal(first.isSessionActive(sid, otherId), false);
    const restarted = new IdentitySessionRepository({ filePath: file });
    assert.equal(restarted.isSessionActive(sid, ownerId), true);
    restarted.revokeSession(sid);
    const afterLogout = new IdentitySessionRepository({ filePath: file });
    assert.equal(afterLogout.isSessionActive(sid, ownerId), false);
    assert.equal(afterLogout.isSessionRevoked(sid), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrupt identity persistence fails closed instead of recreating accounts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-identity-corrupt-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  try {
    fs.writeFileSync(file, '{not-json');
    assert.throws(() => new IdentitySessionRepository({
      filePath: file,
      legacy: { owner_email: 'owner@example.com', owner_claimed: true,
        users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }] },
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verified Supabase Auth identity mapping is durable, unique and bound to the local account', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-supabase-identity-map-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  const authId = '30000000-0000-4000-8000-000000000001';
  try {
    const legacy = {
      owner_email: 'owner@example.com', owner_claimed: true,
      users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }],
    };
    const repository = new IdentitySessionRepository({ filePath: file, legacy });
    repository.linkSupabaseAuthIdentity(ownerId, 'owner@example.com', authId);
    assert.equal(repository.getCredential(ownerId)?.supabase_auth_user_id, authId);
    assert.throws(() => repository.linkSupabaseAuthIdentity(otherId, 'other@example.com', authId));
    const restarted = new IdentitySessionRepository({ filePath: file });
    assert.equal(restarted.getCredential(ownerId)?.supabase_auth_user_id, authId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('local identity file adapter refuses production startup without explicit persistent-host opt-in', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousMode = process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-identity-production-gate-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE;
    assert.throws(() => new IdentitySessionRepository({
      filePath: file,
      legacy: { owner_email: 'owner@example.com', owner_claimed: true,
        users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }] },
    }), /durable shared identity\/session adapter/);
    process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE = 'local-persistent';
    assert.doesNotThrow(() => new IdentitySessionRepository({
      filePath: file,
      legacy: { owner_email: 'owner@example.com', owner_claimed: true,
        users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }] },
    }));
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousMode === undefined) delete process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE;
    else process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE = previousMode;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrupt identity primary recovers only from a validated last-good generation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-identity-last-good-'));
  const file = path.join(dir, '.recursive-earth-identity.json');
  const legacy = {
    owner_email: 'owner@example.com', owner_claimed: true,
    users: [{ id: ownerId, email: 'owner@example.com', password_hash: passwordHash }],
  };
  try {
    const original = new IdentitySessionRepository({ filePath: file, legacy });
    assert.equal(original.getCredential(ownerId)?.password_hash, passwordHash);
    fs.writeFileSync(file, '{corrupt-primary');
    const recovered = new IdentitySessionRepository({ filePath: file });
    assert.equal(recovered.getCredential(ownerId)?.password_hash, passwordHash);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /corrupt-primary/);

    fs.writeFileSync(`${file}.last-good`, '{corrupt-mirror');
    const repairedMirror = new IdentitySessionRepository({ filePath: file });
    assert.equal(repairedMirror.getCredential(ownerId)?.password_hash, passwordHash);
    assert.equal(JSON.parse(fs.readFileSync(`${file}.last-good`, 'utf8')).accounts.length, 1);

    const divergent = JSON.parse(fs.readFileSync(file, 'utf8'));
    divergent.owner_claimed = false;
    fs.writeFileSync(`${file}.last-good`, JSON.stringify(divergent));
    assert.throws(() => new IdentitySessionRepository({ filePath: file }), /generations do not match/);

    fs.writeFileSync(file, '{corrupt-primary-again');
    fs.writeFileSync(`${file}.last-good`, '{corrupt-last-good');
    assert.throws(() => new IdentitySessionRepository({ filePath: file, legacy }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
