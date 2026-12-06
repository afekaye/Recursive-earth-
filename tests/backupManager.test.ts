import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createBackupBundle,
  readVerifiedBackupState,
  verifyBackupRestorability,
} from '../server/backupManager.ts';
import { SessionRepository } from '../server/sessionRepository.ts';

const COUNT_FIELDS = [
  'users',
  'sectors',
  'descendants',
  'version_history_total',
  'ucre_records',
  'recoin_wallets',
  'recoin_ledger',
  'ecosystem_checkpoints',
  'audit_logs',
  'quantum_experiments',
  'afekaye_sessions',
] as const;

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-manager-'));
  return {
    dir,
    backupDir: path.join(dir, 'backups'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function validApplicationState() {
  return {
    users: [{ id: 'owner-1', role: 'owner', email: 'owner@example.com' }],
    policies: {},
    sectors: [{ id: 'sector-1' }],
    descendants: [{
      id: 'descendant-1',
      version: '1.0.0',
      version_history: [{ version: '1.0.0' }, { version: '0.9.0' }],
      lineage_path: ['root-1', 'descendant-1'],
    }],
    ucre_records: [{ id: 'ucre-1' }],
    recoin_wallets: [{ id: 'wallet-1' }],
    recoin_ledger: [{ id: 'ledger-1' }],
    ecosystem_checkpoints: [{ id: 'checkpoint-1' }],
    audit_logs: [{ id: 'audit-1' }],
    quantum_experiments: [{ id: 'experiment-1' }],
    // AFEKAYE feature-session data is application state, not authentication credentials.
    afekaye_sessions: [{ id: 'afekaye-feature-session-1' }],
  };
}

test('backup verification checks every recorded manifest count field', () => {
  for (const field of COUNT_FIELDS) {
    const box = sandbox();
    try {
      const manifest = createBackupBundle({
        state: validApplicationState(),
        trigger: 'manual_owner',
        actorEmail: 'owner@example.com',
        backupDir: box.backupDir,
        reason: 'Backup count regression test',
      });
      const manifestPath = path.join(box.backupDir, `${manifest.id}.manifest.json`);
      const tamperedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        counts: Record<string, number>;
      };
      tamperedManifest.counts[field] += 1;
      fs.writeFileSync(manifestPath, JSON.stringify(tamperedManifest, null, 2));

      const report = verifyBackupRestorability(manifest.id, box.backupDir);
      assert.equal(report.counts_match_manifest, false, `${field} mismatch must fail verification`);
      assert.equal(report.valid_and_recoverable, false, `${field} mismatch must block recovery`);
      assert.ok(
        report.errors.some((error) => error.includes(field)),
        `${field} mismatch should be identified in the verification report`,
      );
    } finally {
      box.cleanup();
    }
  }
});

test('backup verification rejects missing, malformed, and unknown manifest count fields', () => {
  for (const mutation of [
    (counts: Record<string, unknown>) => { delete counts.quantum_experiments; },
    (counts: Record<string, unknown>) => { counts.afekaye_sessions = 'one'; },
    (counts: Record<string, unknown>) => { counts.unrecognized_count = 0; },
  ]) {
    const box = sandbox();
    try {
      const manifest = createBackupBundle({
        state: validApplicationState(),
        trigger: 'manual_owner',
        actorEmail: 'owner@example.com',
        backupDir: box.backupDir,
        reason: 'Malformed manifest count regression test',
      });
      const manifestPath = path.join(box.backupDir, `${manifest.id}.manifest.json`);
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        counts: Record<string, unknown>;
      };
      mutation(parsed.counts);
      fs.writeFileSync(manifestPath, JSON.stringify(parsed, null, 2));

      const report = verifyBackupRestorability(manifest.id, box.backupDir);
      assert.equal(report.counts_match_manifest, false);
      assert.equal(report.valid_and_recoverable, false);
    } finally {
      box.cleanup();
    }
  }
});

test('valid backup verifies every manifest count field', () => {
  const box = sandbox();
  try {
    const manifest = createBackupBundle({
      state: validApplicationState(),
      trigger: 'manual_owner',
      actorEmail: 'owner@example.com',
      backupDir: box.backupDir,
      reason: 'Complete manifest count regression test',
    });
    const report = verifyBackupRestorability(manifest.id, box.backupDir);
    assert.equal(report.counts_match_manifest, true);
    assert.equal(report.valid_and_recoverable, true);
    assert.equal(report.checks.find((check) => check.name === 'counts_match_manifest')?.passed, true);
  } finally {
    box.cleanup();
  }
});

test('application-state restore leaves the separate auth-session repository unchanged and revoked sessions revoked', () => {
  const box = sandbox();
  try {
    const authSessionFile = path.join(box.dir, 'auth-sessions.json');
    const session = {
      sid: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      token: 'revoked-auth-session-token',
      expiresAt: Date.now() + 60_000,
    };
    const sessions = new SessionRepository(authSessionFile);
    assert.equal(sessions.issue(session), true);
    assert.equal(sessions.revoke(session.sid), true);
    const authSessionBytesBeforeRestore = fs.readFileSync(authSessionFile);

    const appState = validApplicationState();
    const manifest = createBackupBundle({
      state: appState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.com',
      backupDir: box.backupDir,
      reason: 'Authentication-session separation regression test',
    });
    const restored = readVerifiedBackupState(
      manifest.id,
      box.backupDir,
      (value): value is ReturnType<typeof validApplicationState> =>
        Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    );

    assert.ok(restored, 'verified application-state backup should restore');
    assert.deepEqual(restored.state, appState);
    assert.deepEqual(
      fs.readFileSync(authSessionFile),
      authSessionBytesBeforeRestore,
      'application-state restore must not rewrite the separate authentication-session repository',
    );
    assert.equal(
      new SessionRepository(authSessionFile).authorize(session),
      false,
      'a revoked authentication session must remain revoked after application-state restore',
    );
  } finally {
    box.cleanup();
  }
});
