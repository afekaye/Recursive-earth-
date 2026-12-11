import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RecursiveEarthStore } from '../server/store.ts';
import { DESKTOP_THEMES } from '../src/lib/desktopRegistry';

test('EARTH Heritage is a selectable first-class desktop theme', () => {
  const theme = DESKTOP_THEMES['earth-heritage'];
  assert.ok(theme);
  assert.equal(theme.id, 'earth-heritage');
  assert.equal(theme.name, 'EARTH Heritage');
  assert.match(theme.surfaceStyle, /#071B13/);
  assert.match(theme.surfaceStyle, /#103A29/);
  assert.match(theme.surfaceStyle, /212, 175, 55/);
  assert.equal(theme.wallpaperUrl, '');
});

test('existing Recursive Earth desktop themes remain available', () => {
  assert.deepEqual(
    Object.keys(DESKTOP_THEMES).sort(),
    ['afekaye-amber', 'earth-heritage', 'lunar-slate', 'quantum-cryostat', 'sovereign-obsidian'].sort()
  );
});


test('canonical server preference validation accepts EARTH Heritage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-desktop-theme-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(dir, '.recursive-earth-state.json'),
      backupRoot: path.join(dir, 'backups'),
    });
    const updated = store.updateDesktopPreferences('desktop-theme-test-user', { theme: 'earth-heritage' });
    assert.equal(updated.theme, 'earth-heritage', 'canonical server allowlist must preserve the selected theme');
    assert.equal(store.getDesktopPreferences('desktop-theme-test-user').theme, 'earth-heritage');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
