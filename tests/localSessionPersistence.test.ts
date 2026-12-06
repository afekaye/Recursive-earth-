import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalSessionPersistence } from '../server/localSessionPersistence.ts';
import { SessionRepository } from '../server/sessionRepository.ts';
import type { SessionPersistence } from '../server/sessionPersistence.ts';

test('local adapter implements the async session contract and exact-token revocation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-local-session-adapter-'));
  try {
    const persistence: SessionPersistence = new LocalSessionPersistence(new SessionRepository(path.join(dir, 'sessions.json')));
    const input = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'opaque-app-session-token',
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    assert.equal(await persistence.issue(input), true);
    assert.equal(await persistence.authorize(input), true);
    assert.equal(await persistence.revoke({ ...input, token: 'wrong-token' }), false);
    assert.equal(await persistence.authorize(input), true);
    assert.equal(await persistence.revoke(input), true);
    assert.equal(await persistence.authorize(input), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
