import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteFile } from '../server/backupManager.ts';
import { commitStateFiles, recoverStateCommit } from '../server/stateCommitJournal.ts';

test('state commit journal restores exact prior files after an interrupted two-file commit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-journal-recovery-'));
  const primary = path.join(dir, '.recursive-earth-state.json');
  const lastGood = `${primary}.last-good`;
  const journal = `${primary}.commit-journal`;
  const previousPrimary = Buffer.from('{"generation":"primary-before"}\n');
  const previousLastGood = Buffer.from('{"generation":"last-good-before"}\n');

  try {
    fs.writeFileSync(primary, previousPrimary);
    fs.writeFileSync(lastGood, previousLastGood);

    const interruptedWrite = (filePath: string, content: string | Buffer): void => {
      if (filePath === lastGood) {
        throw new Error('Simulated process interruption during last-good promotion.');
      }
      atomicWriteFile(filePath, content);
    };

    assert.throws(
      () => commitStateFiles(primary, lastGood, '{"generation":"candidate"}\n', interruptedWrite),
      /rollback is incomplete/
    );
    assert.equal(fs.existsSync(journal), true, 'durable journal must remain when in-process rollback is incomplete');

    // Simulate a fresh process starting and reconciling before loading application state.
    assert.equal(recoverStateCommit(primary, lastGood), 'rolled_back');
    assert.deepEqual(fs.readFileSync(primary), previousPrimary);
    assert.deepEqual(fs.readFileSync(lastGood), previousLastGood);
    assert.equal(fs.existsSync(journal), false, 'recovery must remove the reconciled journal');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('successful state commit writes matching primary and last-good generations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-journal-commit-'));
  const primary = path.join(dir, '.recursive-earth-state.json');
  const lastGood = `${primary}.last-good`;
  const journal = `${primary}.commit-journal`;
  const candidate = '{"generation":"committed"}\n';

  try {
    fs.writeFileSync(primary, '{"generation":"old-primary"}\n');
    fs.writeFileSync(lastGood, '{"generation":"old-last-good"}\n');

    commitStateFiles(primary, lastGood, candidate);

    assert.equal(fs.readFileSync(primary, 'utf8'), candidate);
    assert.equal(fs.readFileSync(lastGood, 'utf8'), candidate);
    assert.equal(fs.existsSync(journal), false);
    assert.equal(recoverStateCommit(primary, lastGood), 'none');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
