import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

test('pending emergency-stop replication gate rejects unreplicated clear and verifies replay', () => {
  const cwd = path.join(process.cwd(), 'docs', 'prototypes');
  const result = spawnSync(
    'python3',
    ['-m', 'unittest', '-v', 'test_pending_stop_replication_gate.py'],
    { cwd, encoding: 'utf8' },
  );
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  assert.equal(result.error, undefined, output);
  assert.equal(result.status, 0, output);
  assert.match(output, /Ran 15 tests/);
  assert.match(output, /OK/);
});
