import assert from 'node:assert/strict';
import test from 'node:test';
import { getUnsavedWindowIdsForAction } from '../src/lib/desktopWindowActions';
import type { DesktopWindowState } from '../src/components/desktop/WindowManager';

function windowState(overrides: Partial<DesktopWindowState> = {}): DesktopWindowState {
  return {
    instanceId: 'window-1',
    appId: 'app:overview',
    title: 'Overview',
    bounds: { x: 10, y: 20, width: 640, height: 480 },
    prevBounds: null,
    isMinimized: false,
    isMaximized: false,
    zIndex: 1,
    isDirty: true,
    history: ['app:overview'],
    ...overrides,
  };
}

test('close warns only when the target window contains unsaved work', () => {
  assert.deepEqual(
    getUnsavedWindowIdsForAction([windowState()], { type: 'close', instanceId: 'window-1' }),
    ['window-1']
  );
  assert.deepEqual(
    getUnsavedWindowIdsForAction([windowState({ isDirty: false })], { type: 'close', instanceId: 'window-1' }),
    []
  );
  assert.deepEqual(
    getUnsavedWindowIdsForAction([windowState()], { type: 'close', instanceId: 'missing' }),
    []
  );
});

test('back preserves dirty work when there is no prior in-window route', () => {
  assert.deepEqual(
    getUnsavedWindowIdsForAction([windowState({ history: ['app:overview'] })], { type: 'back', instanceId: 'window-1' }),
    []
  );
});

test('back requests confirmation before replacing a dirty window with a prior route', () => {
  assert.deepEqual(
    getUnsavedWindowIdsForAction([windowState({ history: ['app:overview', 'app:quantum'] })], { type: 'back', instanceId: 'window-1' }),
    ['window-1']
  );
});

test('reset and sign-out identify every dirty window but ignore clean windows', () => {
  const windows = [
    windowState({ instanceId: 'dirty-a' }),
    windowState({ instanceId: 'clean', isDirty: false }),
    windowState({ instanceId: 'dirty-b' }),
  ];
  assert.deepEqual(getUnsavedWindowIdsForAction(windows, { type: 'reset' }), ['dirty-a', 'dirty-b']);
  assert.deepEqual(getUnsavedWindowIdsForAction(windows, { type: 'sign_out' }), ['dirty-a', 'dirty-b']);
});
