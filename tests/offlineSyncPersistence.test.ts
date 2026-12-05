import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listOfflineMutations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  sortOfflineMutations,
} from '../src/lib/offlineSync';
import { restoreDesktopWindowSnapshot } from '../src/lib/desktopWindowState';
import type { OfflineMutation } from '../src/types/recursiveEarth';
import type { DesktopWindowState } from '../src/components/desktop/WindowManager';

function makeWindow(overrides: Partial<DesktopWindowState> = {}): DesktopWindowState {
  return {
    instanceId: 'window-1',
    appId: 'descendant:app-1',
    title: 'Recovered descendant',
    bounds: { x: 20, y: 30, width: 640, height: 480 },
    prevBounds: null,
    isMinimized: false,
    isMaximized: false,
    zIndex: 11,
    isDirty: false,
    history: ['descendant:app-1'],
    ...overrides,
  };
}

test('offline snapshot and queue APIs report unavailable browser storage explicitly', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: undefined,
  });

  try {
    const saved = await saveOfflineSnapshot('snapshot-storage-unavailable', { value: 'preserve' });
    assert.equal(saved, false, 'storage failure must be visible to the caller');

    const loaded = await loadOfflineSnapshot('snapshot-storage-unavailable');
    assert.equal(loaded.status, 'unavailable');

    const queued = await listOfflineMutations();
    assert.equal(queued, null, 'an unreadable queue must not be mistaken for an empty queue');
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  }
});

test('offline queue entries are replayed in creation order, not IndexedDB key order', () => {
  const queued = [
    {
      id: 'later',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:02.000Z',
      label: 'later',
    },
    {
      id: 'earlier',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:01.000Z',
      label: 'earlier',
    },
  ] as OfflineMutation[];

  assert.deepEqual(sortOfflineMutations(queued).map((item) => item.id), ['earlier', 'later']);
});

test('desktop window hydration preserves valid descendant app IDs not yet in the registry', () => {
  const window = makeWindow();
  const restored = restoreDesktopWindowSnapshot({
    windows: [window],
    activeInstanceId: window.instanceId,
  });

  assert.equal(restored.status, 'valid');
  if (restored.status !== 'valid') return;
  assert.deepEqual(restored.windows, [window]);
  assert.equal(restored.windows[0].appId, 'descendant:app-1');
  assert.equal(restored.activeInstanceId, window.instanceId);
});

test('desktop window hydration replaces missing or minimized active IDs with a visible fallback', () => {
  const first = makeWindow({ instanceId: 'first', zIndex: 11, isMinimized: false });
  const second = makeWindow({ instanceId: 'second', zIndex: 20, isMinimized: false });
  const minimized = makeWindow({ instanceId: 'minimized', zIndex: 30, isMinimized: true });

  const missing = restoreDesktopWindowSnapshot({
    windows: [first, second],
    activeInstanceId: 'missing',
  });
  const hidden = restoreDesktopWindowSnapshot({
    windows: [first, second, minimized],
    activeInstanceId: 'minimized',
  });

  assert.equal(missing.status, 'valid');
  assert.equal(hidden.status, 'valid');
  if (missing.status === 'valid') assert.equal(missing.activeInstanceId, 'second');
  if (hidden.status === 'valid') assert.equal(hidden.activeInstanceId, 'second');
});

test('invalid desktop snapshots are rejected without returning a partial list', () => {
  const restored = restoreDesktopWindowSnapshot({
    windows: [makeWindow(), { instanceId: 'broken', appId: 'missing' }],
    activeInstanceId: 'window-1',
  });

  assert.equal(restored.status, 'invalid');
});
