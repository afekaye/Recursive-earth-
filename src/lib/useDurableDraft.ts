import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteOfflineDraft, loadOfflineDraft, saveOfflineDraft } from './offlineSync';

export type DurableDraftStatus = 'restoring' | 'saved' | 'saving' | 'error';

/**
 * Per-user/per-app local draft persistence. Drafts stay in this browser's
 * IndexedDB; they are never uploaded or replayed as server mutations.
 *
 * A missing draft is different from an unreadable draft. If IndexedDB cannot
 * be read, autosave stays blocked so the initial form state cannot overwrite
 * an existing but temporarily inaccessible draft.
 */
export function useDurableDraft<T>(
  storageKey: string,
  initialValue: T
): {
  value: T;
  setValue: (next: T | ((current: T) => T)) => void;
  status: DurableDraftStatus;
  lastSavedAt: string | null;
  clear: () => Promise<void>;
  saveNow: () => Promise<boolean>;
} {
  const [value, setValueState] = useState<T>(initialValue);
  const [status, setStatus] = useState<DurableDraftStatus>('restoring');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const dirtyRevision = useRef(0);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    hydrated.current = false;
    setIsHydrated(false);
    dirtyRevision.current = 0;
    setStatus('restoring');

    void loadOfflineDraft<T>(storageKey)
      .then((result) => {
        if (!active) return;

        if (result.status === 'unavailable') {
          setStatus('error');
          return;
        }

        if (dirtyRevision.current === 0) {
          if (result.status === 'found') {
            setValueState(result.data);
            setLastSavedAt(result.saved_at);
          } else {
            setLastSavedAt(null);
          }
          setStatus('saved');
          hydrated.current = true;
          setIsHydrated(true);
          return;
        }

        if (result.status === 'found') {
          // User input started before an existing saved draft could be read.
          // Keep both safe: do not overwrite the stored draft automatically.
          setStatus('error');
          return;
        }

        // No prior draft exists, so typing that began during hydration can be saved.
        hydrated.current = true;
        setIsHydrated(true);
        setStatus('saving');
      })
      .catch(() => {
        if (!active) return;
        setStatus('error');
      });

    return () => {
      active = false;
    };
  }, [storageKey]);

  const setValue = useCallback((next: T | ((current: T) => T)) => {
    dirtyRevision.current += 1;
    setValueState((current) =>
      typeof next === 'function' ? (next as (current: T) => T)(current) : next
    );
    setStatus(hydrated.current ? 'saving' : 'error');
  }, []);

  useEffect(() => {
    if (!hydrated.current || !isHydrated || dirtyRevision.current === 0) return;
    const revision = dirtyRevision.current;
    const timer = window.setTimeout(() => {
      void saveOfflineDraft(storageKey, value).then((result) => {
        if (revision !== dirtyRevision.current) return;
        if (result.ok) {
          setLastSavedAt(result.saved_at);
          setStatus('saved');
        } else {
          setStatus('error');
        }
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [storageKey, value, isHydrated]);

  const saveNow = useCallback(async () => {
    if (!hydrated.current) {
      const restore = await loadOfflineDraft<T>(storageKey);
      if (restore.status === 'unavailable') {
        setStatus('error');
        return false;
      }
      if (restore.status === 'found' && dirtyRevision.current === 0) {
        setValueState(restore.data);
        setLastSavedAt(restore.saved_at);
        hydrated.current = true;
        setIsHydrated(true);
        setStatus('saved');
        return true;
      }
      // Explicit Save Now is the user's choice to replace the current stored
      // draft after a read conflict; automatic autosave never does this.
      hydrated.current = true;
      setIsHydrated(true);
    }

    const revision = dirtyRevision.current;
    setStatus('saving');
    const result = await saveOfflineDraft(storageKey, value);
    if (revision === dirtyRevision.current) {
      if (result.ok) {
        setLastSavedAt(result.saved_at);
        setStatus('saved');
      } else {
        setStatus('error');
      }
    }
    return result.ok;
  }, [storageKey, value]);

  const clear = useCallback(async () => {
    dirtyRevision.current += 1;
    setStatus('saving');
    try {
      await deleteOfflineDraft(storageKey);
      setValueState(initialValue);
      setLastSavedAt(null);
      hydrated.current = true;
      setIsHydrated(true);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }, [storageKey, initialValue]);

  return { value, setValue, status, lastSavedAt, clear, saveNow };
}
