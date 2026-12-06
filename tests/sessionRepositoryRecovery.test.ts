import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionRepository } from '../server/sessionRepository.ts';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-session-recovery-'));
  const file = path.join(dir, 'sessions.json');
  return { dir, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function issue(repo: SessionRepository) {
  const input = {
    sid: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    token: 'recovery-test-token-' + crypto.randomUUID(),
    expiresAt: Date.now() + 60_000,
    authProvider: 'local' as const,
  };
  assert.equal(repo.issue(input), true);
  return input;
}

test('repository reclaims a lock left by a crashed process with a dead PID', () => {
  const box = fixture();
  try {
    const lock = box.file + '.lock';
    fs.mkdirSync(lock, { mode: 0o700 });
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: 2_147_483_647,
      createdAt: Date.now() - 120_000,
    }), { mode: 0o600 });
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);

    const repo = new SessionRepository(box.file);
    assert.equal(repo.getStatus().blocked, false);
    assert.equal(fs.existsSync(lock), false, 'abandoned lock directory should be reclaimed');
  } finally {
    box.cleanup();
  }
});

test('repository recovers a lock directory left before owner metadata was written', () => {
  const box = fixture();
  try {
    const lock = box.file + '.lock';
    fs.mkdirSync(lock, { mode: 0o700 });
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);

    const repo = new SessionRepository(box.file);
    assert.equal(repo.getStatus().blocked, false);
    assert.equal(fs.existsSync(lock), false, 'incomplete stale lock should be reclaimed after the safety age');
  } finally {
    box.cleanup();
  }
});

test('existing session files are tightened to owner-only permissions before use', () => {
  const box = fixture();
  try {
    const repo = new SessionRepository(box.file);
    const input = issue(repo);
    fs.chmodSync(box.file, 0o644);

    const reopened = new SessionRepository(box.file);
    assert.equal(reopened.authorize(input), true);
    assert.equal(fs.statSync(box.file).mode & 0o777, 0o600);
  } finally {
    box.cleanup();
  }
});

test('repository fails closed rather than following a session-file symlink', () => {
  const box = fixture();
  try {
    const target = path.join(box.dir, 'outside.json');
    fs.writeFileSync(target, JSON.stringify({ schemaVersion: 1, sessions: [] }), { mode: 0o644 });
    fs.symlinkSync(target, box.file);
    assert.throws(() => new SessionRepository(box.file), /unreadable|symlink/i);
    assert.equal(fs.statSync(target).mode & 0o777, 0o644, 'rejected symlink target must not have its permissions changed');
  } finally {
    box.cleanup();
  }
});

test('failed atomic rename leaves the prior session repository intact', () => {
  const box = fixture();
  const originalRename = fs.renameSync;
  try {
    const repo = new SessionRepository(box.file);
    const existing = issue(repo);
    const mutableFs = fs as unknown as Record<string, (...args: any[]) => any>;
    mutableFs.renameSync = () => {
      const error = new Error('simulated atomic rename failure') as NodeJS.ErrnoException;
      error.code = 'EIO';
      throw error;
    };

    const next = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'rename-failure-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    assert.equal(repo.issue(next), false, 'failed persistence must not report a successful issue');
    assert.equal(new SessionRepository(box.file).authorize(existing), true, 'previous committed session must remain usable');
    assert.equal(new SessionRepository(box.file).authorize(next), false, 'failed session must not appear in persisted state');
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).renameSync = originalRename;
    box.cleanup();
  }
});

test('failed session data write leaves the prior repository intact and fails closed for the new issue', () => {
  const box = fixture();
  const originalWriteFile = fs.writeFileSync;
  try {
    const repo = new SessionRepository(box.file);
    const existing = issue(repo);
    const mutableFs = fs as unknown as Record<string, (...args: any[]) => any>;
    mutableFs.writeFileSync = (file: unknown, ...args: unknown[]) => {
      if (typeof file === 'number') {
        const error = new Error('simulated disk-full condition') as NodeJS.ErrnoException;
        error.code = 'ENOSPC';
        throw error;
      }
      return (originalWriteFile as (...callArgs: any[]) => void)(file, ...args);
    };

    const next = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'disk-full-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    assert.equal(repo.issue(next), false, 'disk-full persistence failure must not report a successful issue');
    assert.equal(new SessionRepository(box.file).authorize(existing), true, 'previous committed session must remain usable');
    assert.equal(new SessionRepository(box.file).authorize(next), false, 'failed session must not appear in persisted state');
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).writeFileSync = originalWriteFile;
    box.cleanup();
  }
});

test('repository times out rather than stealing a lock held by a live process', () => {
  const box = fixture();
  try {
    const lock = box.file + '.lock';
    fs.mkdirSync(lock, { mode: 0o700 });
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      createdAt: Date.now() - 120_000,
    }), { mode: 0o600 });
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);

    assert.throws(
      () => new SessionRepository(box.file),
      /Timed out acquiring session repository lock/
    );
    assert.equal(fs.existsSync(lock), true, 'a live lock owner must never be displaced based only on lock age');
  } finally {
    box.cleanup();
  }
});
