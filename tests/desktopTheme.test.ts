import test from 'node:test';
import assert from 'node:assert/strict';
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
