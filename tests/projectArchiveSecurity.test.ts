import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildRecursiveEarthProjectZip } from '../server/projectArchive.ts';

test('project archive excludes identity credentials, last-good mirrors and commit journals', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-project-archive-identity-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"archive-test"}');
    fs.writeFileSync(path.join(root, 'safe.ts'), 'export const safe = true;');
    fs.writeFileSync(path.join(root, 'custom.identity.json'), '{"accounts":[]}');
    fs.writeFileSync(path.join(root, 'custom.identity.json.last-good'), '{"accounts":[]}');
    fs.writeFileSync(path.join(root, 'custom.identity.json.commit-journal'), '{"schema_version":1}');
    fs.writeFileSync(path.join(root, 'custom-state.last-good'), '{"users":[]}');
    fs.writeFileSync(path.join(root, 'custom-state.commit-journal'), '{"schema_version":1}');

    const archive = buildRecursiveEarthProjectZip(root);
    assert.ok(archive.entries.includes('package.json'));
    assert.ok(archive.entries.includes('safe.ts'));
    assert.ok(!archive.entries.some((entry) => /\.identity\.json(?:\.|$)/i.test(entry)));
    assert.ok(!archive.entries.some((entry) => /\.last-good$/i.test(entry)));
    assert.ok(!archive.entries.some((entry) => /\.commit-journal$/i.test(entry)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
