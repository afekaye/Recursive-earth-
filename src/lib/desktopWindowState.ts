import type { DesktopWindowState, WindowBounds } from '../components/desktop/WindowManager';

export type DesktopWindowSnapshotRestore =
  | {
      status: 'valid';
      windows: DesktopWindowState[];
      activeInstanceId: string | null;
    }
  | {
      status: 'invalid';
      message: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBounds(value: unknown): value is WindowBounds {
  if (!isRecord(value)) return false;
  return (
    typeof value.x === 'number' &&
    Number.isFinite(value.x) &&
    typeof value.y === 'number' &&
    Number.isFinite(value.y) &&
    typeof value.width === 'number' &&
    Number.isFinite(value.width) &&
    value.width > 0 &&
    typeof value.height === 'number' &&
    Number.isFinite(value.height) &&
    value.height > 0
  );
}

function isDesktopWindowState(value: unknown): value is DesktopWindowState {
  if (!isRecord(value)) return false;
  const paramsValid =
    value.params === undefined ||
    (isRecord(value.params) && Object.values(value.params).every((item) => typeof item === 'string'));

  return (
    typeof value.instanceId === 'string' &&
    value.instanceId.length > 0 &&
    typeof value.appId === 'string' &&
    value.appId.length > 0 &&
    typeof value.title === 'string' &&
    isBounds(value.bounds) &&
    (value.prevBounds === null || isBounds(value.prevBounds)) &&
    typeof value.isMinimized === 'boolean' &&
    typeof value.isMaximized === 'boolean' &&
    typeof value.zIndex === 'number' &&
    Number.isFinite(value.zIndex) &&
    typeof value.isDirty === 'boolean' &&
    Array.isArray(value.history) &&
    value.history.every((item) => typeof item === 'string') &&
    paramsValid
  );
}

/**
 * Validate saved window metadata without requiring app IDs to exist in the
 * current registry. Descendant apps can be registered after window hydration.
 * Invalid snapshots are returned as invalid so callers can preserve the
 * original IndexedDB record rather than overwriting it with a partial list.
 */
export function restoreDesktopWindowSnapshot(data: unknown): DesktopWindowSnapshotRestore {
  if (!isRecord(data) || !Array.isArray(data.windows)) {
    return {
      status: 'invalid',
      message: 'The saved desktop window snapshot has an invalid structure.',
    };
  }

  if (!data.windows.every(isDesktopWindowState)) {
    return {
      status: 'invalid',
      message: 'The saved desktop window snapshot contains invalid entries; the original snapshot was preserved.',
    };
  }

  const windows = data.windows;
  const requestedId =
    typeof data.activeInstanceId === 'string' ? data.activeInstanceId : null;
  const requestedWindow = windows.find(
    (window) => window.instanceId === requestedId && !window.isMinimized
  );
  const fallbackWindow = windows
    .filter((window) => !window.isMinimized)
    .sort((a, b) => b.zIndex - a.zIndex)[0];

  return {
    status: 'valid',
    windows,
    activeInstanceId: requestedWindow?.instanceId ?? fallbackWindow?.instanceId ?? null,
  };
}
