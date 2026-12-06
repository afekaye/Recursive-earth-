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

    const [revoked, staleAuthorized] = await Promise.all([
      Promise.resolve().then(() => revoker.revoke(issued.sid)),
      Promise.resolve().then(() => staleAuthorizer.authorize(issued)),
    ]);
    assert.equal(revoked, true);

    // Revocation runs first in the controlled schedule. Both operations are
    // launched concurrently; a stale authorization must still fail.
    assert.equal(
      staleAuthorized,
      false,
      'authorization racing with durable revocation must not accept stale in-memory state'
    );
    assert.equal(new SessionRepository(box.file).authorize(issued), false);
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

test('separate Node processes serialize concurrent revocation and issuance without losing either update', async () => {
  const { spawn } = await import('node:child_process');
  const box = fixture();
  const readyA = path.join(path.dirname(box.file), 'ready-a');
  const readyB = path.join(path.dirname(box.file), 'ready-b');
  const barrier = path.join(path.dirname(box.file), 'start');
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const runWorker = (action: 'revoke' | 'issue', record: ReturnType<typeof session>, readyFile: string) => {
    const modulePath = path.resolve(process.cwd(), 'server/sessionRepository.ts');
    const script = `
      import fs from 'node:fs';
      import { SessionRepository } from ${JSON.stringify(modulePath)};
      const repo = new SessionRepository(${JSON.stringify(box.file)});
      fs.writeFileSync(${JSON.stringify(readyFile)}, 'ready');
      while (!fs.existsSync(${JSON.stringify(barrier)})) await new Promise(r => setTimeout(r, 5));
      const result = ${action === 'revoke'
        ? `repo.revoke(${JSON.stringify(record.sid)})`
        : `repo.issue(${JSON.stringify(record)})`};
      process.stdout.write(String(result));
    `;
    const child = spawn('node', ['--import=tsx', '--input-type=module', '-e', script], {
      cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const closed = new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
      child.on('close', code => resolve({ code, stdout, stderr }));
    });
    return { closed };
  };

  try {
    const revoked = session('cross-process-revoke-token');
    const retained = session('cross-process-issue-token');
    assert.equal(new SessionRepository(box.file).issue(revoked), true);

    const workerA = runWorker('revoke', revoked, readyA);
    const workerB = runWorker('issue', retained, readyB);
    const deadline = Date.now() + 10_000;
    while ((!fs.existsSync(readyA) || !fs.existsSync(readyB)) && Date.now() < deadline) await wait(10);
    assert.ok(fs.existsSync(readyA) && fs.existsSync(readyB), 'both independent processes must load before the race starts');

    fs.writeFileSync(barrier, 'go');
    const [a, b] = await Promise.all([workerA.closed, workerB.closed]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(a.stdout, 'true');
    assert.equal(b.stdout, 'true');

    const persisted = new SessionRepository(box.file);
    assert.equal(persisted.authorize(revoked), false, 'concurrent issuance must not overwrite another process revocation');
    assert.equal(persisted.authorize(retained), true, 'concurrent revocation must not overwrite another process issuance');
  } finally {
    box.cleanup();
  }
});
