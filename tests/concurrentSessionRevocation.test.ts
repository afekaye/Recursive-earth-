import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionRepository } from '../server/sessionRepository.ts';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-concurrent-session-'));
  const file = path.join(dir, 'sessions.json');
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function session(token: string) {
  return {
    sid: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    token,
    expiresAt: Date.now() + 60_000,
    authProvider: 'local' as const,
  };
}

test('concurrent repository instances cannot authorize a session after another instance revokes it', async () => {
  const box = fixture();
  try {
    const issued = session('concurrent-revocation-token');
    const issuer = new SessionRepository(box.file);
    assert.equal(issuer.issue(issued), true);

    // Both instances load the same active state before the race begins.
    const revoker = new SessionRepository(box.file);
    const staleAuthorizer = new SessionRepository(box.file);

    const [revoked] = await Promise.all([Promise.resolve().then(() => revoker.revoke(issued.sid))]);
    assert.equal(revoked, true);

    // A fresh read must observe revocation; a stale instance must not bypass it.
    assert.equal(new SessionRepository(box.file).authorize(issued), false);
    assert.equal(
      staleAuthorizer.authorize(issued),
      false,
      'stale in-memory state must never authorize after durable revocation'
    );
  } finally {
    box.cleanup();
  }
});

test('concurrent repository instances preserve independent session issues without lost updates', async () => {
  const box = fixture();
  try {
    // Construct both instances before either write, reproducing stale snapshots.
    const first = new SessionRepository(box.file);
    const second = new SessionRepository(box.file);
    const a = session('concurrent-issue-token-a');
    const b = session('concurrent-issue-token-b');

    const results = await Promise.all([
      Promise.resolve().then(() => first.issue(a)),
      Promise.resolve().then(() => second.issue(b)),
    ]);
    assert.deepEqual(results, [true, true]);

    const persisted = new SessionRepository(box.file);
    assert.equal(persisted.authorize(a), true, 'first concurrent issue must not be lost');
    assert.equal(persisted.authorize(b), true, 'second concurrent issue must not be lost');
  } finally {
    box.cleanup();
  }
});
