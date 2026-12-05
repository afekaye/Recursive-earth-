import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteOfflineDraft, loadOfflineDraft, saveOfflineDraft } from './offlineSync';

export type DurableDraftStatus = 'restoring' | 'saved' | 'saving' | 'error';

/**
 * Per-user/per-app local draft persistence. Drafts stay in this browser's
 * IndexedDB; they are never uploaded or replayed as server mutations.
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
    void loadOfflineDraft<T>(storageKey).then((record) => {
      if (!active) return;
      if (dirtyRevision.current === 0) {
        if (record) {
          setValueState(record.data);
          setLastSavedAt(record.saved_at);
        } else {
          setLastSavedAt(null);
        }
        setStatus('saved');
      } else {
        // Preserve typing that began before IndexedDB hydration completed.
        setStatus('saving');
      }
      hydrated.current = true;
      setIsHydrated(true);
    }).catch(() => {
      if (!active) return;
      hydrated.current = true;
      setIsHydrated(true);
      setStatus('error');
    });
    return () => { active = false; };
  }, [storageKey]);

  const setValue = useCallback((next: T | ((current: T) => T)) => {
    dirtyRevision.current += 1;
    setValueState((current) => typeof next === 'function'
      ? (next as (current: T) => T)(current)
      : next);
    setStatus('saving');
  }, []);

  useEffect(() => {
    if (!hydrated.current || dirtyRevision.current === 0) return;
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
    await deleteOfflineDraft(storageKey);
    setValueState(initialValue);
    setLastSavedAt(null);
    setStatus('saved');
  }, [storageKey, initialValue]);

  return { value, setValue, status, lastSavedAt, clear, saveNow };
}
