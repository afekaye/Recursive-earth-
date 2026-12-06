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

test('ambiguous atomic rename failure preserves prior bytes and leaves restart quarantined', () => {
  const box = fixture();
  const originalRename = fs.renameSync;
  try {
    const repo = new SessionRepository(box.file);
    issue(repo);
    const priorBytes = fs.readFileSync(box.file);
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
    assert.deepEqual(fs.readFileSync(box.file), priorBytes, 'the previous file remains intact in this injected failure');
    assert.equal(fs.existsSync(box.file + '.recovery-required'), true, 'rename outcome uncertainty must retain the marker');
    assert.throws(() => new SessionRepository(box.file), /unfinished durable commit marker/i);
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
    let fileWrites = 0;
    mutableFs.writeFileSync = (file: unknown, ...args: unknown[]) => {
      if (typeof file === 'number' && ++fileWrites === 2) {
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

test('restart fails closed after a separate process is killed during a marked session-data write', async () => {
  const { spawn } = await import('node:child_process');
  const box = fixture();
  const marker = path.join(box.dir, 'write-started');
  const childSession = {
    sid: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    token: 'killed-writer-token-' + crypto.randomUUID(),
    expiresAt: Date.now() + 60_000,
    authProvider: 'local' as const,
  };
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const modulePath = path.resolve(process.cwd(), 'server/sessionRepository.ts');
    const script = `
      import fs from 'node:fs';
      import { SessionRepository } from ${JSON.stringify(modulePath)};
      const original = fs.writeFileSync;
      let fileWrites = 0;
      fs.writeFileSync = (file, ...args) => {
        if (typeof file === 'number' && ++fileWrites === 2) {
          original(${JSON.stringify(marker)}, 'entered');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
        }
        return original(file, ...args);
      };
      const repo = new SessionRepository(${JSON.stringify(box.file)});
      repo.issue(${JSON.stringify(childSession)});
    `;
    child = spawn(process.execPath, ['--import=tsx', '--input-type=module', '-e', script], {
      cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
      child!.on('close', (code, signal) => resolve({ code, signal }));
    });

    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(marker) && Date.now() < deadline) {
      if (child.exitCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fs.existsSync(marker), 'child must reach the session data write while holding the repository lock');
    child.kill('SIGKILL');
    const outcome = await closed;
    assert.equal(outcome.signal, 'SIGKILL', stderr);

    const lock = box.file + '.lock';
    const ownerPath = path.join(lock, 'owner.json');
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as { pid: number; createdAt: number };
    owner.createdAt = Date.now() - 120_000;
    fs.writeFileSync(ownerPath, JSON.stringify(owner));
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);

    assert.throws(() => new SessionRepository(box.file), /unfinished durable commit marker/i,
      'a restart must fail closed after a process dies during a marked commit');
    assert.throws(() => new SessionRepository(box.file), /unfinished durable commit marker/i,
      'the persistent marker must continue to block until controlled operator recovery');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    box.cleanup();
  }
});

test('failed file fsync does not commit a session or damage the prior repository', () => {
  const box = fixture();
  const originalFsync = fs.fsyncSync;
  try {
    const repo = new SessionRepository(box.file);
    const existing = issue(repo);
    let fileFsyncs = 0;
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = (fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) return originalFsync(fd);
      if (++fileFsyncs === 1) return originalFsync(fd);
      const error = new Error('simulated storage flush failure') as NodeJS.ErrnoException;
      error.code = 'EIO';
      throw error;
    };

    const next = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'fsync-failure-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    assert.equal(repo.issue(next), false, 'a failed durable flush must not report a successful session issue');
    assert.equal(new SessionRepository(box.file).authorize(existing), true, 'the last committed session must remain intact');
    assert.equal(new SessionRepository(box.file).authorize(next), false, 'the unflushed session must not become visible');
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = originalFsync;
    box.cleanup();
  }
});


test('unsupported directory fsync rejects the write before the session-file rename', () => {
  const box = fixture();
  const originalFsync = fs.fsyncSync;
  try {
    const repo = new SessionRepository(box.file);
    const input = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'unsupported-dir-fsync-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = (fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) {
        const error = new Error('directory fsync is unsupported') as NodeJS.ErrnoException;
        error.code = 'EINVAL';
        throw error;
      }
      return originalFsync(fd);
    };

    assert.equal(repo.issue(input), false, 'durable marker creation is mandatory before rename');
    assert.equal(fs.existsSync(box.file), false, 'session data must not be renamed without a durable marker');
    assert.equal(fs.existsSync(box.file + '.recovery-required'), true, 'uncertain marker cleanup must remain fail-closed');
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = originalFsync;
    box.cleanup();
  }
});

test('directory fsync I/O failure leaves a recovery marker and blocks the repository', () => {
  const box = fixture();
  const originalFsync = fs.fsyncSync;
  try {
    const repo = new SessionRepository(box.file);
    const input = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'directory-eio-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = (fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) {
        const error = new Error('simulated directory storage I/O failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalFsync(fd);
    };

    assert.equal(repo.issue(input), false, 'an uncertain directory commit must not report successful issuance');
    assert.throws(() => repo.getStatus(), /blocked after an integrity failure/i,
      'the same repository instance must remain blocked after uncertain commit durability');
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = originalFsync;
    box.cleanup();
  }
});


test('failure after the data rename leaves the durable marker for restart-time quarantine', () => {
  const box = fixture();
  const originalFsync = fs.fsyncSync;
  try {
    const repo = new SessionRepository(box.file);
    const input = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'post-rename-failure-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    let directorySyncs = 0;
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = (fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) {
        directorySyncs += 1;
        if (directorySyncs === 2) {
          const error = new Error('simulated post-rename directory fsync failure') as NodeJS.ErrnoException;
          error.code = 'EIO';
          throw error;
        }
      }
      return originalFsync(fd);
    };

    assert.equal(repo.issue(input), false);
    assert.equal(directorySyncs, 2, 'marker directory entry is synced before the data rename');
    assert.equal(fs.existsSync(box.file + '.recovery-required'), true);
    assert.throws(() => new SessionRepository(box.file), /unfinished durable commit marker/i);
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = originalFsync;
    box.cleanup();
  }
});

test('failure to durably remove the marker keeps restart blocked after a completed data sync', () => {
  const box = fixture();
  const originalUnlink = fs.unlinkSync;
  try {
    const repo = new SessionRepository(box.file);
    const input = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'marker-removal-failure-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    (fs as unknown as Record<string, (...args: any[]) => any>).unlinkSync = (file: fs.PathLike) => {
      if (String(file) === box.file + '.recovery-required') {
        const error = new Error('simulated marker removal failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalUnlink(file);
    };

    assert.equal(repo.issue(input), false);
    assert.equal(fs.existsSync(box.file), true, 'renamed session data is present but must not be trusted automatically');
    assert.equal(fs.existsSync(box.file + '.recovery-required'), true);
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).unlinkSync = originalUnlink;
    box.cleanup();
  }
});


test('marker file fsync failure prevents rename and preserves the previous session file', () => {
  const box = fixture();
  const originalFsync = fs.fsyncSync;
  try {
    const repo = new SessionRepository(box.file);
    const existing = issue(repo);
    const priorBytes = fs.readFileSync(box.file);
    let fileFsyncs = 0;
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = (fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) return originalFsync(fd);
      if (++fileFsyncs === 1) {
        const error = new Error('simulated recovery-marker fsync failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalFsync(fd);
    };

    const next = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'marker-fsync-failure-token-' + crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
      authProvider: 'local' as const,
    };
    assert.equal(repo.issue(next), false, 'session data must not be renamed if the marker itself cannot be fsynced');
    assert.deepEqual(fs.readFileSync(box.file), priorBytes);
    assert.equal(fs.existsSync(box.file + '.recovery-required'), false, 'marker cleanup is safe because no rename was attempted and directory sync succeeded');
    assert.equal(new SessionRepository(box.file).authorize(existing), true);
  } finally {
    (fs as unknown as Record<string, (...args: any[]) => any>).fsyncSync = originalFsync;
    box.cleanup();
  }
});
