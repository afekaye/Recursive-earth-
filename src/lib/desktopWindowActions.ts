import type { DesktopWindowState } from '../components/desktop/WindowManager';

export type PendingWindowAction =
  | { type: 'close'; instanceId: string }
  | { type: 'back'; instanceId: string }
  | { type: 'reset' }
  | { type: 'sign_out' };

/**
 * Return the dirty windows an action would discard or replace.
 * Back with no in-window history only minimizes the window and preserves work.
 */
export function getUnsavedWindowIdsForAction(
  windows: DesktopWindowState[],
  action: PendingWindowAction
): string[] {
  if (action.type === 'reset' || action.type === 'sign_out') {
    return windows.filter((window) => window.isDirty).map((window) => window.instanceId);
  }

  const target = windows.find((window) => window.instanceId === action.instanceId);
  if (!target || !target.isDirty) return [];
  if (action.type === 'back' && target.history.length <= 1) return [];
  return [target.instanceId];
}
