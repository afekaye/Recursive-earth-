import assert from 'node:assert/strict';
import test from 'node:test';
import { getUnsavedWindowIdsForAction } from '../src/lib/desktopWindowActions';
import type { DesktopWindowState } from '../src/components/desktop/WindowManager';

function makeWindow(
  instanceId: string,
  overrides: Partial<DesktopWindowState> = {}
): DesktopWindowState {
  return {
    instanceId,
    appId: 'app:files',
    title: 'Files',
    bounds: { x: 20, y: 30, width: 640, height: 480 },
    prevBounds: null,
    isMinimized: false,
    isMaximized: false,
    zIndex: 11,
    isDirty: true,
    history: ['app:files', 'app:descendants'],
    ...overrides,
  };
}

test('direct close requires confirmation for a dirty window', () => {
  const window = makeWindow('dirty');
  assert.deepEqual(
    getUnsavedWindowIdsForAction([window], { type: 'close', instanceId: 'dirty' }),
    ['dirty']
  );
});

test('close of a clean or missing window does not require discard confirmation', () => {
  const clean = makeWindow('clean', { isDirty: false });
  assert.deepEqual(
    getUnsavedWindowIdsForAction([clean], { type: 'close', instanceId: 'clean' }),
    []
  );
  assert.deepEqual(
    getUnsavedWindowIdsForAction([clean], { type: 'close', instanceId: 'missing' }),
    []
  );
});

test('back-navigation requires confirmation only when it replaces a dirty in-window route', () => {
  const dirty = makeWindow('dirty');
  const noHistory = makeWindow('no-history', { history: ['app:files'] });
  assert.deepEqual(
    getUnsavedWindowIdsForAction([dirty], { type: 'back', instanceId: 'dirty' }),
    ['dirty']
  );
  assert.deepEqual(
    getUnsavedWindowIdsForAction([noHistory], { type: 'back', instanceId: 'no-history' }),
    []
  );
});

test('layout reset requires confirmation for every dirty window', () => {
  const windows = [
    makeWindow('first'),
    makeWindow('clean', { isDirty: false }),
    makeWindow('second'),
  ];
  assert.deepEqual(getUnsavedWindowIdsForAction(windows, { type: 'reset' }), [
    'first',
    'second',
  ]);
});

test('sign out requires confirmation while any window has unsaved work', () => {
  const windows = [makeWindow('dirty'), makeWindow('clean', { isDirty: false })];
  assert.deepEqual(getUnsavedWindowIdsForAction(windows, { type: 'sign_out' }), ['dirty']);
});
